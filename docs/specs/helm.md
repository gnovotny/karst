# Helm

## Scope

Helm is the project assistant inside the running application. The labels people read call it Studio; code, attributes, storage keys and this spec say Helm. It owns:

- the Helm part of the project document: the `[data-helm-shell]` aside, its tab hosts and chrome;
- the Karst-generated application root that mounts the embedded panel, and the standalone panel
  that runs while no application does;
- the service-owned Pi RPC sessions that back Helm conversations (one Pi Worker thread natively,
  which also runs the service's own Pi calls), their launch, the RPC client and the browser command set;
- app requests: the agent's `app_observe` and `app_act` calls, run by the browser tab that sent the turn's message;
- the browser transport for conversations, settings, history, configuration, secrets,
  dependencies and project lifecycle;
- `HelmState`, the one reducer that interprets Pi's events for the service and the browser;
- conversations and the composer as Helm presents them: the conversation list, transcript, queue,
  extension dialogs and per-tab memory;
- the History, AI, Settings, Logs, Programs and Resources tabs as presentations of service operations or
  page samples, and the Structure tab's host ([Projection](projection.md) owns its content);
- the frozen UI stylesheet, the theme fallback, Helm's own theme and Helm's use of catalog components.

Helm adds no mutation path. Every source change an agent makes goes through the conversation's grant and the shared gate
([Authoring surface](authoring-surface.md)). Conversation identity, the project conversation store, conversation
policies, application and program chats, grants, writer holds and drafts are Authoring surface's; Helm shows them.
Classifier routes, classifier turns and questions, Send-time page context and the element picker are
[Classifier](classifier.md)'s. Revision history, milestones, restore and historical mode are
[Accepted history](accepted-history.md)'s; the History tab presents them. Programs and component error containment are
[Execution](execution.md)'s. Publication, the shell document's delivery and the library partition are
[Client delivery](client-delivery.md)'s. The Tailwind pipeline is [Styling](styling.md)'s, components are
[Catalog](catalog.md)'s, `karst start`, `karst.config.json` and the `.env` file are [Project](project.md)'s, and the
browser runtime and its browser Pi binding are [Browser runtime](browser-runtime.md)'s.

Code:

- `packages/client-runtime/src/karstbox-bridge.ts` (the page bridge and Helm's wait) and
  `helm-document.ts` (the stored layout's rule, the generated root's mark and the dock's contract).
- `packages/helm/src/panel/`: the panel, chrome, tabs and channels; `helm-root.tsx`,
  `helm-root.server.ts` and `helm-root-shape.ts` (generated root); `helm-shell.ts` (tabs and
  hosts); `use-helm.ts` (`HelmBinding`); `storage.ts` (per-tab memory).
- `packages/helm/src/*-protocol.ts`: wire codecs for configuration, secrets, accounts, project lifecycle,
  export, projection and the program workspace.
- `packages/chat/src/`: `protocol.ts` (wire protocol and Pi decoding), `state.ts` (`HelmState`,
  `reduceHelm`), `binding.ts` (the page's `ConversationsChannel`), `settings-protocol.ts`,
  `activity-model.ts` and `activity-list.tsx` (turns, rows, stop lines and the summary card), `provider-error.ts` (a provider error's sentence), `app-executor.ts` (the document's
  [app request](#app-requests) executor; its DOM driver is `client-runtime/src/page-driver.ts`), and the transcript, composer and queue parts the panel shares with application chats.
- `packages/project-service/src/`: `helm-session.ts` (`HelmSession`, `HelmSessionSet`), `helm-mirror.ts` (serving's copy
  of open questions, catalog values, the agent attachment registry's grants and the program conversation links the
  catalogue lists), `helm-port.ts` (gateway seam), `helm-management.ts` and `helm-configuration.ts` (Providers),
  `pi-worker-host.ts` and `pi-worker.ts` (the Pi Worker), `pi-worker-platform.ts` (its platform;
  `browser-pi-worker-platform.ts` in the browser image), `pi-service.ts` (the service's Pi calls, Worker requests) and
  `pi-service-operations.ts` (what those calls run), `helm-run-marker.ts`, `helm-turn-metrics.ts`, `app-requests.ts` and
  `app-request-result.ts` (app requests), `render-evidence.ts` and `render-evidence-routes.ts` (render evidence, the
  event log, the `observe` hint), `project-lifecycle-routes.ts`, `project-export-route.ts`, `project-logs-route.ts`,
  `project-resources.ts` and `system-resource-usage.ts` (Resources), `configuration-commands.ts`,
  `shell-panel-library.ts`; routes in `gateway/helm.ts` (conversations, settings, logs, resources) and
  `author-routes.ts` (history, dependencies, configuration, secrets, restart and reset, export, projection), which the
  gateway forwards through the author request port (`gateway/author.ts`).
- `packages/browser-shell/src/`: `project-shell-assets.ts` (document shape),
  `project-browser-helm.ts` (standalone panel), `project-browser-chrome.ts`,
  `project-browser-history.ts`, `project-browser-settings.ts`, `project-shell-module-loader.ts`.
- `packages/karst/src/exports/helm.ts` (`karst/helm`), `helm.server.ts` (its `node` condition) and `helm/panel.ts`
  (`karst/helm/panel`); `scripts/gen-ui-style.mts` → `packages/helm/src/ui-style.gen.css`.

## Contract

### Page structure

`ProjectShellAssets.start` writes the Helm aside before the application mount, a plain `<div data-project-application>`
(the application owns its landmarks, its own `<main>` included), so the shell's `inert` on the mount never reaches Helm.
The UI stylesheet `<link>` precedes the shell stylesheet and every adopted project stylesheet.

| Host | Tab | Content |
|---|---|---|
| `[data-helm-chrome]` | — | `mountHelmChrome`: tab list (at most 428 px wide), footer (the resource slot, the link status slot, Pin, Close), layout. Carries the page bridge. |
| `[data-helm]` | Chat | The embedded panel (portalled) or the standalone panel. |
| `[data-projection]` | Structure | `mountProjectionPanel`, on the tab's first show. Carries the graph module URL. |
| `[data-history]` | History | `mountHistoryPanel`, on the tab's first show. |
| `[data-providers]` | AI | `mountProvidersPanel`, on the tab's first show. |
| `[data-settings]` | Settings | `mountSettingsPanel`, on first show; in a browser editor after the first delivery, whose sections still mount on the tab's first show. Carries the shell's page bridge (`karstboxBridge`). |
| `[data-logs]` | Logs | `mountLogsPanel`, on the tab's first show. |
| `[data-resources]` | Resources | `mountResourcesPanel`, on the tab's first show. Carries the page bridge in karstbox. |
| `[data-programs]` | Programs | No module. Each panel portals its program workspace here. |
| `[data-helm-dock]` | — | No module. Each panel portals its dock's wrapper here ([Dock](#dock)); the standalone panel's carries `data-helm-standalone`, so the hide rule below leaves one dock. The dock's host: a body child right after the aside, not in it, written without `hidden` and taking no box (`display: contents`); a shell element under the fence ([Client delivery](client-delivery.md#browser-protocol)) and one of the capture's excluded roots. |

The tabs are `chat`, `projection`, `history`, `providers`, `settings`, `logs`, `programs`, `resources` (`HELM_TABS`).
Each aside host is a tab panel; switching tabs hides hosts and keeps every mounted section. The shell writes every
aside host but `[data-helm]` with `hidden`, matching its initial `data-tab="chat"`. Under `<html data-karstbox>` the
chrome offers no `logs`, as the browser runtime keeps no log (`helmTabsFor`).

Shell modules are the session library partition's `karst/helm/panel` root and the base runtime at content-addressed
release URLs (`/m/r/`), the URLs an application of the same partition reaches, so the page runs one Solid, catalog, chat
and Helm. The hosts load a project module (`/m/`, `shellPanelLibraryV1`) that registers the root's lazy table, then
re-exports the root, so Helm's lazy implementations (`Markdown`) load before any application link; the shell serves them
too. A replaced shell reloads its document (`shellReplaced`), so shell and link agree per key, except when a source
checkout's library swap lands during a first load: a changed key then fails the link. With no partition the hosts show
`Studio could not load`; each load failure shows its reason; a failed standalone load retries on `setApplicationMounted`.

The shell starts the chrome once it has read the bootstrap. In a browser editor (`<html data-karstbox>`) Helm does not
render while the frame is hidden (`whenHelmMayRender`, `karstbox-bridge.ts`): the chrome, the eager Settings mount and
the standalone panel load and mount only after the first delivery mark
([Client delivery](client-delivery.md#browser-feed-and-installation)) or once the frame's document intersects the
viewport, whichever comes first, and then after the next paint, so the application paints first. Without
`IntersectionObserver` only the mark ends the wait; without `MutationObserver` nothing waits. Any other document mounts
them without waiting.

So the application paints at the width it keeps, the shell first sets the stored layout on the aside (`data-state`,
`data-mode`, `--host-helm-width`) by the chrome's rule (`helm-document.ts`); in a hidden frame, 0 wide, the mode and
width wait for a `ResizeObserver`, which reports after the shown frame's first layout and before its first paint. On a
client-rendered browser document, the chrome moves the mount after the application's first paint, which loses focus,
resets a nested scroll and reloads an iframe.

A browser document that names a release has no `modulepreload` links for the panel; it preloads
the release's own library closure. A browser document with no release yet (a first visit's or a
restart's first document) and any other document that offers Helm preload them.

### `karst/helm`

`packages/karst/src/exports/helm.ts` exports `createHelmRoot` and `mountEmbeddedHelmPanel`.

`karst/helm/panel` (`exports/helm/panel.ts`) exports `HelmPanel`, `mountHelmChrome`, `mountHelmPanel`,
`mountHistoryPanel`, `mountLogsPanel`, `mountProjectionPanel`, `mountProvidersPanel` and `mountSettingsPanel`.
`helm-root.tsx` reaches it by `import("./helm-panel")`, which the release build writes as a literal
`import("karst/helm/panel")` (`helmPanelReferencePlugin`), so the library partition links it as a lazy edge of the root
([Client delivery](client-delivery.md#library-partition)). Neither is author-importable.

### Generated root

The client compiler wraps every publication's executable entry in a generated initializer:
`createHelmRoot(entry, fault, clientOnly)` from `karst/helm` (`client-input.ts`, `HELM_ROOT_SPECIFIER`). The entry is
the generated Router root or the authored entry, which renders any authored Router. The project service's production
composition sets `helmRoot: true` for every publication, SSR included.

The root's owner shape is `[Errored → entry, ClientOnly → panel]` (`helmRootShape`), identical on
server and browser, so SSR markup hydrates unchanged.

| Input | Meaning |
|---|---|
| `fault` (`HelmRootFaultPort`) | Called once per contained error. `false` while the revision root's first mount runs: the boundary rethrows. `true` afterwards: the error is reported and the fallback shows. With `"panel"`, the embedded panel stopped on an error of its own: the runtime reports it and answers `true`. |
| `clientOnly` (`HelmRootClientOnly`) | The served library's `ClientOnlyAfterHydration`. Renders nothing on the server and while hydrating. |

The browser root's fallback is a catalog-free `ProjectFailure` section. The embedded panel loads `karst/helm/panel` one
frame after the first paint, in a browser editor only after the first delivery too, and renders `HelmPanel` with
application access into `helmElement(document)` once the shell marks a release running in the application container
(`data-project-version`): a cold install commits before the client confirms it, and a panel rendered between would first
say no application runs. Its first render sets `<html data-helm-embedded>`, which tells the shell a panel is coming, and
disposal clears it. A failed load shows `Studio could not load` there, offers a page reload and leaves the application
running: the browser keeps a failed `import()`'s result for its URL, so only a new document loads it again. The server
root renders no panel. An island document mounts the embedded panel with `mountEmbeddedHelmPanel` once the island hydrated.

Both reach one component, which loads and renders nothing under `<html data-helm-withheld>`: no panel code, no
`[data-helm]` element and no channel. The shell sets the mark from the bootstrap's `helmWithheld`
([Accounts: Gate](accounts.md#gate)) before any release installs. Such a document has no Helm aside, so no tab finds a
host or loads a module. This is presentation: the gate holds every route the panel calls.

### Standalone panel

`createStandaloneHelm` (`project-browser-helm.ts`) mounts `mountHelmPanel` into a `[data-helm-standalone]` wrapper
inside `[data-helm]`. From its start until an element (a panel or a failure notice) is in `[data-helm]`, it holds
`data-helm-panel-pending` on `<html>`, cleared in the next frame, so the chrome shows no launcher before a panel's dock
could show. `setApplicationMounted(mounted, installing)` arbitrates:

- no application, or an application without an embedded panel: the standalone panel mounts;
- an embedded panel appears as an element child of `[data-helm]`: the standalone panel is disposed,
  and its load failure notice counts. Until then a shown one stays, also under `data-helm-embedded`;
- a release installing into a document with no application, or a client still `waiting` in a client-rendered document
  that links its selected release's stylesheet ([Client delivery](client-delivery.md#browser-protocol)): a
  not-yet-mounted standalone panel waits; one already shown stays. So a reload with a served release renders one panel,
  the embedded one; a first install that ends without an application (`held`, `terminal`, `disconnected`), or a client
  still `waiting` when its feed reaches no service or 10 s after the document started (`RELEASE_WAIT_DEADLINE_MS`;
  either also removes the link), mounts it, and a release that installs later hands over from it as above;
- a browser editor whose frame is hidden and whose first delivery is unmarked: a not-yet-mounted standalone panel and
  its module wait ([Page structure](#page-structure)). The wait's end re-applies the last `setApplicationMounted` call
  after the next paint. A `refused` start or a user-fault boot hold mounts the panel at the mark, and a frame the page
  shows unmarked (status `served` or `none`, a disconnected feed) mounts it once visible. An `installed` release whose
  generated root marked the document (`data-helm-embedded`) mounts none, so a normal boot renders one panel, nor does a
  system-fault hold, whose frame the page removes.

The standalone panel has no application access: it sends no page context, shows no pick button and marks each message
`noApp: true`; the page-context and app-use switches are off and say "No app is running on this page." (`STANDALONE_PAGE_REASON`).

### Pi children

`HelmSessionSet` (`helm-session.ts`) implements `ProjectHelmPort` and `ProjectHelmManagementPort` (`helm-port.ts`). It
holds one `HelmSession` child per live conversation and an idle session that answers what needs no Pi.

The service's main isolate loads no Pi. Its own Pi uses are operations of one port, `piService` (`pi-service.ts`), each
over cloneable inputs and outputs (`pi-service-operations.ts`): the Providers snapshot, model list and auth status;
login and logout; settings writes and the device id, under Pi's settings lock; the classifier's model calls; next steps;
the conversation list, replay and fork; and compaction settings. Each call is a request to the Pi Worker, which runs it
with Pi's own API over files it reads anew per call. A login's `notify` and `prompt`, and a test's `fetch`, relay back
to the caller as messages. A Worker that ends fails its pending calls with `PiWorkerEndedError` (`pi-worker-ended`),
which each surface reports through its diagnostic (for Providers, KST_HELM_SETTINGS_FAILED `credential-committed` for a
login or logout it cut off, which reads as possibly committed, and KST_HELM_SETTINGS_STORE_FAILED for other calls). The
browser runtime runs the same Pi Worker host and Worker; what differs is the Worker's platform, `pi-worker-platform.ts`,
which the browser image swaps for `browser-pi-worker-platform.ts` (installing Pi's image group, the Worker's
environment), and Pi's library loader ([Browser runtime](browser-runtime.md#pi-binding)).
`scripts/lint-production-import-closure.mjs` (`ALLOWED_PI_IMPORTERS`) refuses a project-service module that imports
`@earendil-works/*` or a module that loads Pi unless it is the Pi Worker's.

A child is one conversation for its whole life: a Pi SDK session in the service's one Pi Worker
thread (`pi-worker-host.ts`, `pi-worker.ts`), natively and in the browser runtime, where the thread
is a guest thread of the service process ([Browser runtime](browser-runtime.md)). Its launch:

| Step | Rule |
|---|---|
| Selection | The project's remembered provider selection, Pi harness only; with none, the default for the signed-in providers (`defaultPiSelection`, `provider-default-model.ts`), read from Pi's catalogue at each start and never saved: the newest Terra (`gpt-<version>-terra`) for the OpenAI pair (a saved login before an environment key, else `openai-codex` before `openai`), then the newest Sonnet (`claude-sonnet-<version>`, a dated snapshot ranked by its version) for `anthropic`, then the newest Terra for `openrouter`, each at `medium`; for any other signed-in provider Pi's own default (`PI_PROVIDER_DEFAULTS`, Pi's `defaultModelPerProvider`), else Pi's first signed-in model; a saved Karst key (`karst`) comes after all of these, and runs the default chat model of `KARST_MODELS` (`openai/gpt-6.1-terra`, pinned, not the newest); with none signed in, the first Terra or Sonnet in that order (`openai-codex` first). A saved preference without a model takes this default with its saved reasoning. When Pi's configuration cannot be read, the start takes `openai-codex/gpt-6.1-terra` at `medium` and Pi reports the problem. A reopened conversation with messages instead keeps the model and thinking level its file records when Pi has that model and its provider signed in, and the session still offers it (`modelChoiceRefusal`); otherwise the remembered selection is set. So a reload, an instructions restart or an Apply keeps the chat's model, except that a start under a remembered selection other than the one this conversation's session last started under (a changed default model or level, then Apply) sets the new selection. |
| Client | The pinned `@earendil-works/pi-coding-agent` (`PINNED_PI_VERSION`), never probed: `PINNED_PI_PREFLIGHT` is its capability proof. Helm loads it once through its public SDK in the Pi Worker (in the browser runtime from the image's Pi bundle), which serves each conversation with Pi's RPC loop copied into `pi-rpc-mode.js`; an install without the pinned version's command, or a browser launch before Pi's image group is installed, is KST_HELM_CLIENT_UNAVAILABLE `client-missing`. An invalid remembered selection is KST_AGENT_CLIENT_UNAVAILABLE. |
| Grant | `attachConversation(binding)` from the runtime's attachment handlers ([Authoring surface](authoring-surface.md)). Its release is one request, `releaseAgent` (`releaseAgentGrant`, `attachment.ts`): authoring rolls back a grant Pi never consumed and detaches any other, deciding on the registry's live state; a grant already gone answers done. |
| Claim | The provider session claim for `(pi, sessionId)`, bound to the pid that runs the child; a held claim is KST_PROVIDER_SESSION_IN_USE. A separate process's claim is released once `/proc` proves it exited. A Worker session is bound to the service's own pid, so its claim is released after the session's `close`, and a restarted service finds it stale. |
| Files | Owner-only configuration in a per-launch directory under `.karst/tmp/agent/`. The Pi bridge configuration names the launch's `mcp-client.json` (`agentClientPath`), not a proxy command: Karst's extension runs the agent MCP proxy inside the Pi Worker, so a conversation starts no proxy process. |
| Command | `buildProviderCommand` with `--mode rpc`, the session id, and `--session-dir` set to the project conversation store. The Worker reads the same settings from its `piRpcSession` options, not its argv: model, thinking level, system prompt, tool allowlist, Karst's extension with this launch's MCP configuration, and the session; the session's working directory is the project workspace. |
| Environment | `composeProviderEnvironment` (allowlist and overlay). The allowlist admits every variable Pi's providers read (`PI_PROVIDER_ENVIRONMENT`; a test reads the installed Pi's names), so a chat reaches every provider Pi does from the environment; a key a `models.json` entry names by its own variable is not admitted, and project secrets never reach Pi. The Pi Worker's environment is that environment without the overlay's per-launch keys, which reach the session as options; in the browser runtime the Worker's platform then blanks every provider credential variable, adds the three runtime profile variables and sets `KARST_PI_PRESENTATION_PROFILE=direct` ([Browser runtime](browser-runtime.md#pi-binding)). It is fixed when the Worker starts: a launch with another environment refuses while any session is live, and otherwise restarts the Worker. A service Pi call uses the running Worker, or starts one with the service's own environment through the same filter and platform. The Worker starts on the first launch, call or Helm hold and stops 5 minutes after its last session ended, its last call settled and its last hold was released. The set holds it while any client has its events stream open (`holdPi`, `nodePiWorkerHold`): the first hold starts it as a call does and has it import Pi's library and Karst's extension, opening no session and reading no credential, so a first send finds both loaded; a warm that fails leaves the first launch or call to start the Worker. A launch that brings its own `spawn` warms only through its own `holdPi`. Natively its HTTP dispatcher is Pi's own setup (proxy and idle timeout from Pi's global settings), applied before each session opens and each call runs, so a call sees the same setup whether or not a conversation opened first; the browser runtime's Worker applies none. Nothing of an idle Worker holds the process open. |

No Pi session starts at service start or on subscription; an open events stream only warms the Pi Worker. A conversation without a child answers `stop`,
`abort` and `cancel` with ok, answers `classifier_route`, `confirm_operation` and the accepted
view's `source_list` from service state, and refuses `dismiss_editor_request`. `answer_preview`, `app_started`,
`app_step`, `app_result` and `app_stop` never start a child, nor does `set_instruction_set`, which restarts only a live child, nor `delete_conversation`: it stops a live child, deletes the session file and index row of a Helm or application chat, and sends every client watching it `unavailable` (`session-not-found`), so a tab showing it moves to a new chat; it refuses `transition-busy` while the chat works, has queued sends (also a restart's, before its child starts) or a terminal holds it, and `not-allowlisted` for a program conversation. Every other command, reads included, starts its child first.

### Pi RPC client

- Framing is LF over raw bytes; an optional CR is stripped. A line over `HELM_PI_LINE_MAX_BYTES` (32 MiB) is dropped as
  a malformed notice and fails the pending command whose response id its first 512 bytes name. A line that does not
  decode fails its correlated command the same way. An id-less failed response fails every pending command.
- Karst's copy of Pi's RPC loop (`pi-rpc-mode.js`, whose header lists its differences from Pi) answers `get_tree`
  and `get_entries` with each entry trimmed to what Helm reads of it (`replyEntry`): its id, parent, type, timestamp
  and custom type, the node's label, a message's role and timestamp, its preview text, its image blocks, and a
  `karst-revision` record's `acceptedRevisionId` and a `karst-web-search` record's `v`, `reply` and first 20 sources'
  `url` and `title` (which `HelmTreeEntryV1` carries as `webSources`). A user
  message keeps its text parts whole; any other message and a custom message keep text parts until their joined text
  passes 512 characters, each cut to 512, and a summary its first 512 characters. Every image block, of any message or custom message, stays in order as a stub,
  `{ type: "image", mimeType, data: "", dataLength }` with `dataLength` its base64 length, so the image cap below can
  count it; a user message holds only text and image parts, so each keeps its session-file content index. Other parts
  (tool calls, thinking) and every other field (custom entry data, tool arguments, `details`, bash output) are dropped;
  they stay in the session file. So an entry other than a user message holds at most about 1,000 characters of text
  besides its image stubs, whatever its body.
- The `get_messages` reply and the `agent_end` event are Pi's, untrimmed, except that the copied loop writes each image
  block as the same stub, so a conversation's images never put those lines over the bound. `get_messages` holds the
  context's messages, never a custom entry, plus (idle) each reply `karst_retry` took out of it, for the retry's line. Every trim happens while the reply is built or serialized: Pi's live
  messages and entries, which the next model call, compaction and tree navigation read, and the session file keep the
  bytes. Every other record, a user message's `message_end` included, carries its images whole. The reply decoders
  keep only an image's `mimeType`.
- Commands and responses correlate by id. Every command except `compact` and `extension_ui_response`
  has a response deadline (60 s); a missed deadline ends Pi with KST_HELM_SESSION_ENDED.
- `agent_settled` is idle; `agent_end` changes nothing.
- Blocking `extension_ui_request` dialogs (`select`, `confirm`, `input`, `editor`) are relayed to the browser and
  answered with `extension_ui_response`, which is written without awaiting a Pi response. An answer must name an open
  dialog of the current run before its deadline and fit its method (`confirmed` for `confirm`, a listed option for
  `select`, a `value` otherwise) or be `cancelled`. The first answer wins, across tabs; any other refuses
  KST_HELM_COMMAND_REFUSED `malformed`. A dialog carrying Pi's `timeout` is withdrawn at that deadline with a
  `dialog-timed-out` notice. `abort` and `cancel` first cancel every open dialog. `notify` becomes a notice;
  `setStatus`, `setWidget` and `setTitle` become `extension-ui-unsupported` notices or nothing; `set_editor_text`
  becomes an editor request.
- Pi stdout is decoded leniently (`decodePiOutputLine`): unknown types, blocks and roles keep their
  raw type. Everything crossing the browser boundary is decoded exactly (`own*V1`).
- Pi's stderr is drained and discarded; it never reaches a browser, diagnostic or log. A Worker
  session has no stderr of its own; the Worker's stdout and stderr are drained the same way. The
  in-process agent MCP proxy writes a failure to the Worker's stderr, so it is discarded too.
- Stop closes stdin, sends SIGTERM after 3 s and SIGKILL after 6 s. Shutdown also sends SIGTERM at once. A Worker
  session's handle reports its exit, and then `close`, only once the session can no longer write its session file: the
  Worker aborts its agent run and closes the file to new entries first; disposal (extension shutdown hooks, the MCP
  client) may continue after that. Closing stdin disposes the session, then exits 0. SIGTERM disposes it, then exits
  143; a SIGTERM while a disposal is under way exits 143 at once. SIGKILL exits at once with that signal; a Worker that
  does not confirm it within 3 s is terminated. A Worker that ends, or an unhandled error in any of its sessions, ends
  every conversation it holds with exit 1.

### Command set

`POST /__karst/conversations/<id>/commands` takes `HelmCommandRequestV1` `{id, command, expectedContextToken?}`.

| Kind | Commands |
|---|---|
| Pi RPC (`HELM_PI_COMMAND_TYPES`) | `prompt`, `steer`, `follow_up`, `abort`, `clear_queue`, `get_state`, `get_messages`, `get_entries`, `get_available_models`, `set_model`, `get_available_thinking_levels`, `set_thinking_level`, `compact`, `get_commands`, `fork`, `get_tree`, `set_session_name`, `extension_ui_response` |
| Service (`HELM_PANEL_COMMAND_TYPES`) | `start`, `stop`, `source_list`, `catalog_components`, `navigate_tree`, `dismiss_editor_request`, `classifier_answer`, `classifier_route`, `set_instruction_set`, `delete_conversation`, `send`, `cancel`, `confirm_operation`, `answer_preview`, `app_started`, `app_step`, `app_result`, `app_stop` ([App requests](#app-requests)) |

`new_session`, `switch_session` and `get_session_stats` (service-internal), `bash`, `export_html`
and every other Pi command are not expressible from the browser. `prompt`, `steer`, `follow_up`
and `send` may carry `pageContext`, `applicationNodes`, `references`, `appUse: false` and `noApp: true`
(`HelmMessageAppV1`); `prompt` and `send` may carry `classifierForm`. The service removes these before Pi.

`references` (`HelmReferenceV1`, `chat-references.ts`) say what each `@` spelling in `message` names: an `element` names
a `pageContext.selections` index, a `node` an `applicationNodes` index, a `file` a project-relative path (no control
character or line separator) and a `catalog` a `karst/catalog` export name. A message carries at most 32; a spelling is
`@` and a slug (`[A-Za-z0-9_-]` runs joined by dots, at most 64 characters with the `@`). The decoder refuses
KST_HELM_COMMAND_REFUSED `malformed` an index that names nothing, an index or spelling named twice, and a spelling that
does not stand exactly once as a whole token in `message`; selections and nodes without a reference stay legal. Paths
and names are not checked on receipt: the agent's own read reports a missing one. Pi receives the text as sent, then a
`<karst-context>` entry per file, catalog and node reference (`- reference <spelling> <kind> <identity>`, a node as
`node <kind> <id> <name>`), an `application-node` entry per node no reference names, and the page block, where an
element reference's spelling starts its `Selected` line ([Classifier: Page context](classifier.md#page-context-1)). How
a message whose references name a file, catalog component or node routes is
[Classifier: Routes and settings](classifier.md#routes-and-settings)'s.

`source_list` takes `match`, which keeps the paths holding that text, folded for case and diacritics, as the agent's
tool does, ranked before the limit: a file name equal to the text (with or without its extension) first, then one
starting with it, then the rest, each in path order. `catalog_components` answers `HelmCatalogComponentsV1`: the served
catalog projection's components by export name with their descriptions, in catalog order, less those the posture
withholds (auth components with auth off); it starts no Pi.

Context-sensitive commands (`prompt`, `steer`, `follow_up`, `fork`, `navigate_tree`, `set_session_name`,
`classifier_answer`, and `source_list` of the draft view) must name the current `contextToken`.

`HelmCommandResponseV1` is `{id, ok: true, command, data?}` or `{id, ok: false, failure}` where the failure is a Pi
error or a coded diagnostic. `fork` answers the new conversation id; `confirm_operation` answers
`HelmOperationConfirmationV1`. A `dbc1_` id reaches the database cleanup owner ([Data](data.md)) only while the held
operation is that id with a row plan: `completed` answers `saved`, `waiting` and `unknown` `uncertain`, anything else
`refused` with its diagnostics. Any other `dbc1_` id, a column or entity cleanup's included, answers `unavailable`, as
does every `dbc1_` id in a conversation whose policy excludes `cleanup_database` (a program chat). Other ids go to the
source-target coordinator.

`answer_preview {questionId, consent?, choices?, renames?}` records the person's answer to a streamed call's preview
question through the preview coordinator ([Authoring surface](authoring-surface.md#source-targets-and-previews)), a
request to authoring, and answers `{status: "taken"}` or its KST_PREVIEW_ANSWER_NOT_RECORDED. The call is the one whose attachment key is this
conversation's id, so another conversation's answer refuses `closed`. The question (`HelmQuestion` kind `preview`) opens
on that conversation at the coordinator's request (`HelmSessionSet.askPreview`, which answers whether it shows) and is
held by the set until it resolves: a conversation without a child shows it in its idle view and snapshots, and a child
started later receives it. A call without `io.karst/tool-call-id`, a key that names no conversation, or a policy
refusing `answer_preview` shows nothing, and an admission question then stops the call's preview. The coordinator
posts, when it changes, the KST_TYPE_ERROR row count of what the call last painted (`HelmSessionSet.previewTypeErrors`; 0 once
a clean one paints or the preview ends); the key's running child records it (`preview-type-errors {toolCallId, count}`,
in `HelmState.previewTypeErrors` until 0, the call's `tool_execution_end`, Pi's end or `replace-conversation`).

### Browser routes

Every route is on the project browser gateway and keyed by the tab's client id (`x-karst-project-client`).

| Route | Shape |
|---|---|
| `GET /__karst/conversations/events` | SSE, one per client; a page with a stream fetch on `Symbol.for("karst.page-stream-fetch.v1")` (`PAGE_STREAM_FETCH`, `page-channel.ts`) opens it as a virtual stream of the tab's [stream mux](client-delivery.md#gateway). `x-karst-conversation-cursors` is the client's subscription set, but a chat it created stays until named: `<id>=<incarnation>.<seq>` resumes, `<id>=` asks for a snapshot. Frames: `HelmConversationRecordV1`, `unavailable`, id-less `event: history` status frames. 15 s heartbeat. The page applies the frames one read completes in one task (`readHelmSse`), each delivered to its listeners, so a page behind the stream renders them in one flush. Helm's binding (`useHelmBinding`) publishes a streamed delta (`isStreamedDelta`: a `message_update` `*_delta` or a `tool_execution_update`) at the next animation frame, or after `STREAMED_PUBLISH_FALLBACK_MS` (100 ms) when no frame comes, as in a hidden tab; any other record, a command's answer, a link change or a switch publishes at once, with the deltas pending before it. |
| `POST /__karst/conversations/subscriptions` | `{subscribe?, unsubscribe?}` → the client's whole set, or `session-not-found`. |
| `GET /__karst/conversations` | The catalogue (`HelmSessionListV1`), with `setAside` (each `{label, folder, reason}`) after an open moved working state aside, until a new Helm chat follows a list naming it ([Authoring surface: Conversations](authoring-surface.md#conversations)). `?kind=app` lists application chats only; any other query is 400 KST_HELM_COMMAND_REFUSED `malformed`. |
| `POST /__karst/conversations` | `ConversationCreateRequestV1` (`helm`, `app`, `program`). No kind starts Pi. A `helm` create may name `route` and `instructionSet`, a list of instruction options in any order (omitted: the project's), stored sorted and fixed once the chat has a message; an unknown or repeated option, or two of one group, refuses KST_HELM_COMMAND_REFUSED `malformed` (the registry's own check, as at attach) and writes no row. |
| `POST /__karst/conversations/<id>/commands` | One command (above). A body that does not decode is 400 KST_HELM_COMMAND_REFUSED (413 for `oversize`); every answer of the session set, refusals included, is 200. |
| `GET /__karst/conversations/<id>/images/<timestamp>/<index>` | One image a user message sent: the image block at content `index` of the user message whose Pi `timestamp` (ms) it is, answered as its bytes with its type, `image/png` or `image/jpeg` (`conversationImagePathV1`). |
| `GET /__karst/conversations/<id>/files/<attachment id>` | One text file a message sent, by its listed id, from its `karst-attachments` entry: `text/plain; charset=utf-8`, `Content-Disposition: attachment` with the name (`conversationFilePathV1`). |
| `GET /__karst/settings[?conversationId]`, `GET /__karst/settings/launch`, `POST /__karst/settings/commands`, `GET /__karst/settings/login`, `POST /__karst/settings/login/answer` | Providers (`settings-protocol.ts`). |
| `POST /__karst/history/commands` | `BrowserHistoryRequestV1`: `read_history`, `update_history`, `view_revision`, `restore_revision`. A `restore_revision` must name `expectedLatest` (400 without it). Each names a revision by its full selector; a `{ref}` is 400 KST_HISTORY_REQUEST_INVALID. Results and `event: history` frames are revision 2. The status (`BrowserHistoryStatusV1`) carries `shortLength`, the sequence beside `latest` (`latestSequence`), `active` and `served`, `agentEditing`, `untouchedStarter` and `starterContent` (history keeps the starter's opening content). |
| `POST /__karst/configuration/commands` | `status`, `set`, `replace` over `karst.config.json`. |
| `POST /__karst/secrets/commands` | The project `.env`. |
| `POST /__karst/accounts/commands` | Accounts and invites, with auth enabled and for an admin (`accounts-protocol.ts`; [Accounts: Account operations](accounts.md#account-operations)). |
| `POST /__karst/dependencies/commands` | `add`, `remove`, `update`, `confirm`, `decline`, `status`. `status` answers the held change, the last settled one, `ended` (the last result of each change that waited for confirmation and then settled, oldest first, at most 64, for the service's lifetime), `waiting` (the ids of such changes not yet settled, a confirm being installed included) and `direct` (`DirectDependencyV1`): each package the latest accepted `package.json` declares, sorted by name, with the specifier of the first of `dependencies`, `optionalDependencies`, `devDependencies`, `peerDependencies` that declares it, `dev` when that is `devDependencies`, the version the accepted lockfile's root locks (else null), and `release` (remove and update refuse a release package); a specifier may be empty. `directDependenciesOf` reads it with no install or network, again only when the accepted dependency files' bytes change. |
| `GET`, `POST /__karst/project/replay` | The replay control, in both runtimes: `GET` answers its view, a JSON `POST` applies a command ([Replay control](#replay-control)). |
| `POST /__karst/project/replay` `{load}` | Karstbox's in-place replay load ([Project](project.md#in-place-replay-load), [Browser runtime](browser-runtime.md)), also while no replay is served: exactly `{load: {file, confirmed}}`, a replay file `checkReplayFile` admits and a boolean, up to 1 MiB (`LOAD_MAX_BYTES`); else 400 `project-replay-invalid: <reason>`, over it 413, natively 404. JSON replies (`ReplayLoadReplyV1`): 200 `{revision: 1, outcome: "loaded"}`; 409 `{outcome: "refused", code: "KST_REPLAY_IN_PLACE_REFUSED", reason, message}`; 500 `{outcome: "failed", code: "KST_REPLAY_IN_PLACE_FAILED", step, message}`. Needs an issued client, and with auth enabled an author. `private, no-store`. |
| `POST /__karst/project/restart`, `/reset` | `{endRuns}` → 202 once taken. 404 where `karst start` does not supervise the service. |
| `POST /__karst/project/export` | `{kind: "probe"}` or `{kind: "export", database?}` (`sqlite` · `postgres`; absent, the project's default). `export` answers an attachment zip; `probe` answers revision 2 `{default, modes: {sqlite, postgres}}`, each mode `{available: true}` or `{available: false, diagnostic}` with the refusal its export would answer. |
| `POST /__karst/project/deploy` | `{kind: "status", deployId?}`, `{kind: "deploy", acceptTerms: true}`, `{kind: "update", deployId, resetData?: true}` (a live row; 409 while its Delete runs), `{kind: "delete", deployId}` (409 while its update runs) or `{kind: "forget", deployId}` (ended rows; a live one is 409 KST_HISTORY_REQUEST_INVALID) → `ProjectDeployStatusV1` revision 3 (`project-deploy-protocol.ts`): whether Deploy can run (`{available: false, diagnostic}` otherwise), the latest deploy (`idle`, `running` with its stage, `deployed`, `updated`, `failed` with its diagnostics, or `deleted`; an update's states name the deploy in `updates`) and `deploys`, the list, with `unsaved` while its latest change is not saved ([Browser runtime: Deploy](browser-runtime.md#deploy)). A started or joined deploy is 202; Deploy unavailable and a Delete Cloudflare refused are 409 with the export route's refusal. `status` naming a deploy that neither runs, nor is the latest, nor is listed answers it `failed` with KST_CLOUDFLARE_DEPLOY_INTERRUPTED. No reply carries an account's token. Answers 404 without an exporter. |
| `GET /__karst/project/logs[?after=<cursor>]` | Logs: `{revision, lines, cursor, truncated}`, whole lines of `.karst/logs/activity.log`, at most 256 KiB (`project-logs-protocol.ts`). Needs an issued client, and with auth enabled an author ([Accounts: Gate](accounts.md#gate)). A log it cannot read is 500 KST_PROJECT_HOST_OPERATION_FAILED, and a project with no log yet answers no lines. Answers 404 where the service keeps no log (the browser runtime). `private, no-store`. |
| `GET /__karst/project/resources` | Resources: `NodeResourceSampleV1` (`project-resources-protocol.ts`), the machine's logical CPUs, CPU percent and memory used, total and source (`linux`, else `fallback`), then a row per Karst process (Service, App server, each type checker: memory and CPU percent of one core) and service Worker (Authoring, Pi: used heap and event-loop busy percent), each figure a value or its reason. A process's first reading is `measuring`; one whose answer is late past 1 s or missing is `not-reported`. Keys are launch ids (`service`, `authoring`, `pi`, `app-server-<n>`, `checker-<n>`), never pids. One sampler (`project-resources.ts`) shares a sample for 1 s and stops, dropping its baselines, 6 s after the last read. Needs an issued client, and with auth enabled an author. A query is 400, another method 405. Answers 404 under the browser runtime. `private, no-store`. |
| `GET /__karst/project/status` | `ProjectStatusV1` revision 3 (`project-protocol.ts`, `project-status-route.ts`), read per request: `starter` (the recorded starter's title, `recordedStarterTitleReader`: this release's `starter.json` title, else its name; null without a record; read once per run), `appDatabase` (an app database of any kind is retained), `envKeys` (the project `.env`'s lines that are neither blank nor a comment) and `conversations` (`projectConversations`): `other` for a program or application row, or a stored session file with a message entry on any branch (`sessions.messages`) that is not the served replay's (every file while none is served); else `replay` when a session file exists, `none` without one (a row without its file counts as none). A message is the replay's when it is a system message (Pi records the system prompt as one), a tool result, an assistant message on `karst-replay`/`replay`, or a user message whose text without host blocks (`withoutHostBlocks`) includes one of the replay's prompts; Karst's records and automatic continuations are custom entries, not messages. Needs an issued client, and with auth enabled an author. Another method 405; 404 where serving composes none. `private, no-store`. |
| `POST /__karst/application/{read,graph,write,element,catalog,check,rebase}` | The Structure tab: the projection, the Structure view's selection, inspector and palette, and a drag's move check. Shapes, outcomes and the agent-turn lock are [Authoring surface: Application writes](authoring-surface.md#application-writes)'s; codecs are `packages/helm/src/projection-protocol.ts`. The channel (`projection-channel.ts`) reports a check's refusal, a 500 included, as refused, never unknown: a check saves nothing. |
| `POST /__karst/application/source/list`, `/source/read` | The accepted source, read with no conversation, Pi or attachment, through the accepted observation tools (`createPatchSourceObservationToolsV1`) the runtime builds over its protocol host; the tools own the fields and limits. `list` takes `{pathPrefix?, cursor?, limit?}` and answers `source_list`'s result unchanged: `files` rows `{path, utf8Bytes, logicalLines, contentHash}` of the accepted `.ts`, `.tsx` and `.css` files (not `.module.css`) in path order, `limit` 1 to 200 (default 100). A page holds fewer rows than `limit` when more would pass the tools' 64 KiB result bound, and carries `nextCursor` while rows remain; the cursor is sent again with the same `pathPrefix` and `limit`. `read` takes `{path, startLine?, lineCount?}` and answers `source_read`'s result for that one selection: `lineCount` 1 to 1,000 (default 200), `startLine` from 1 (default 1). Refusals keep the tool's diagnostics. 400: another key, or a body that is not an object (KST_SOURCE_REQUEST_INVALID, the route's own); a value the tool refuses (KST_PATCH_REQUEST_INVALID, a cursor sent with another request included) or one over a tool limit, a path or prefix over 512 bytes included (KST_PATCH_REQUEST_TOO_LARGE). 413: a body over 64 KiB. 409: a path that is no accepted source file, being missing, not portable (`../a.ts`, `/etc/x`) or not `.ts`, `.tsx` or `.css` (`package.json`), and a `pathPrefix` that is not portable (KST_SOURCE_PATH_CONFLICT); a read over the 64 KiB result bound (KST_SOURCE_READ_TOO_LARGE); a cursor of an earlier head (KST_PATCH_BASIS_STALE). 500: only system faults, such as no accepted source to read (KST_TOOL_INVOCATION_OUTCOME_UNKNOWN). Codecs are `packages/helm/src/projection-protocol.ts`; the port is the projection's. |
| `POST /__karst/application/source/assets`, `/source/asset` | Files' project assets at the accepted head, read from its loaded material (`AcceptedAssetsV1`), in either source mode. `assets` takes `{}` and answers `{revision: 1, outcome: "assets", assets}`, each `{path, byteLength, mimeType, contentId}` in path order, every asset in one reply. `asset` takes `{path}` and answers 200 with the bytes, the content type `projectAssetContentTypeV2` gives and `x-content-type-options: nosniff`; a path that is no asset is 409 KST_SOURCE_PATH_CONFLICT `missing-source`. 400: another key (KST_SOURCE_REQUEST_INVALID). 500: no accepted head (KST_INTERNAL_FAULT). |
| `POST /__karst/application/stylesheet`, `/stylesheet/write` | Settings → Appearance's project rows. The read answers `{basis, path, text}` of the one accepted `.css` file importing `karst/catalog/theme.css`, else 409 KST_APP_STYLESHEET_NOT_UNIQUE (none or several). The write `{requestId, basis, path, text, title}` replaces that file's text as one revision titled `title`, a source edit through the gate (`source-edit-v2`) on the projection write's attachment key, writer hold, `requestId` recovery and KST_HELM_EDIT_DURING_AGENT_TURN lock; a moved head refuses KST_SOURCE_TARGET_STALE, another path KST_APP_STYLESHEET_NOT_UNIQUE, a gate refusal with the gate's diagnostics and a save asking a person's confirmation KST_MALFORMED_WIRE_INPUT, and every write refusal is 409. A write the gate does not save discards its draft before it answers, so the key's draft stays clean. Codecs are `packages/helm/src/app-stylesheet-protocol.ts`; the port is the projection's. |
| `/__karst/program/*` | The program workspace ([Execution](execution.md)). |

`HelmSseRecordV1` is `snapshot {incarnation, seq, state}`, `event {…, event}` (a Pi event) or
`action {…, action}` (a `HelmActionV1`). Every record after a snapshot is exactly one reducer input.
Cursors are per conversation and per service incarnation.

A restart or reset request that is not a JSON POST is 415, an oversize body 413, a bad shape 400.
The first request that passes its checks is taken; every later one gets 202 with the taken action,
even a reset after a restart. Restart first checks configuration drift (409 KST_RESTART_CONFIGURATION_INVALID plus the drift
diagnostic); reset first checks the starter (409 KST_STARTER_RECORD_UNUSABLE) and the database kind (409 KST_RESET_MANAGED_DATABASE).
Then a running turn, or a generation run authoring claimed, is 409 KST_AGENT_RUNS_ACTIVE without `endRuns`;
with it the claimed runs are cancelled, then the running turns aborted, before the 202. New run
claims wait while the request decides, and refuse `generation-unavailable` after a 202.

### Replay control

`GET`, `POST /__karst/project/replay` (`replay-route.ts`, `ReplayViewV1` and `ReplayControlCommandV1` in
`@karst/chat/replay`), in both runtimes:

- `GET` answers the view (revision 4): `loadId` (one per replay opened), the scenario's prompt turns' prompts, `turns` (each scenario turn's `kind`, `prompt` or `continuation`, and `stopped: true` on a turn the person stopped), each call's `id`, issued `callId`, turn, tool, `recorded` and `answer`, `model` (the scenario's `source.model`, else null), `name` (the scenario's `replay.title`, else `source.name`, the recorded chat's name, else null), `onDivergence`, `holdBefore`, and `state` `{speed, paused, stopped, checkedThrough, held, conversation}` (`speed` starts at the file's `speed` option, else 2), `held` naming each waiting request's hold (`{kind: "results", turn, through}`, `{kind: "call", id}`, `{kind: "answers", id}`, `{kind: "app", after}`: a request whose place follows one of the person's writes not yet run, or `{kind: "stop", turn}`: the request past a `stopped` turn's end, held until its client goes, as Helm's cancel makes it, and then answered with nothing), `conversation` the one the replay plays in: the first whose Pi request reached the route (its `x-client-request-id`, Pi's session id), null before; any other conversation's request, and one without the header, gets the stop line, unheld, and its log row names it in `mismatch` instead of `stopped`.
- A JSON `POST` of `{loadId, speed?, paused?, stop?: true, release?, checkedThrough?, uncheck?, asked?, answered?}` applies it and answers the view (another `loadId` is 409 `project-replay-closed`): `speed` in (0, 16], `release` a `holdBefore` call (a `stop` also ends that hold, and the answer ends with the stop line instead of the call), `checkedThrough` a scenario call (an earlier one keeps the later), `uncheck` a scenario call (a `checkedThrough` at or past it becomes the call before it, D27), `asked` `{call, question}` a preview question of a call whose `answer` holds `preview`, `answered` the same with the `choices` and `renames` ids its answer gave and `consent: true` when it answered admission (none when a newer question replaced it).
- Such a streamed save waits after its last argument delta, before `function_call_arguments.done` (so before Pi runs it), until no question `asked` for it lacks its `answered`, at least one was answered and the answers gave every id of the recorded `preview` (and consent, when recorded); or a `stop`, also one before the hold began, after which the call never finishes and the answer ends `response.failed` (code `replay_stopped`, the stop line as its message); or 10 s of play (paused time not counted), when the service logs it, marks the hold `expired` in the replay log and sends the save.
- Under `onDivergence: "stop"` (the default) a request carrying a result past `checkedThrough` waits until a `checkedThrough` reaches it or `stop`, after which it and every later request get the stop line; pause holds a stream between deltas.
- The scenario's `app` entries, the person's writes, run one at a time in order once their place is reached (`checkedThrough` reaches the call or a later one, or a request past its results hold reaches past the place), each on the app's host under its recorded invocation id ([Data: Invocation journal](data.md#invocation-journal)); a refusal or another terminal kind than the recorded one is logged as a divergence and, under `stop`, stops the replay ([replay tool README](../../tools/replay/README.md)).
- A bad body is 400 `project-replay-invalid: <reason>`, another type 415, over 4 KiB 413, another method 405. Needs an issued client, and with auth enabled an author. It reads the replay slot per request (`ProjectReplaySlot`; a load stops the replay it replaces, and a command reaching that one is 409 too); with no replay served a `GET` is 204 (no console error) and natively a `POST` 404 `project-replay-unavailable`. `private, no-store`.

### State

`HelmState` (`state.ts`) holds one conversation: `connection` (`idle`, `starting`, `running`, `ended`), `attachment`
(`none`, `browser`, `terminal-held`), `session`, `contextToken`, `contextReady`, `tree`, `messages`, `queue`
(`steering`, `followUp`, `host`), `model`, `pendingUi`, `editorRequest`, `notices`, `openQuestions`,
`previewTypeErrors`, `appRequests`, `classifierTurn`, `classifierWaiting`, `programs`, `route`, `nextSteps`,
`contextUsage`, `nextMessageOrdinal` and `openMessageKey`. `ownHelmStateV1` is its exact codec.

`HelmBinding` (`use-helm.ts`) is the panel's only view: `state`, `view` (link, failures,
`loading`: the selected conversation's first snapshot has not arrived; one refused as gone is forgotten),
`conversationId`, `select`, `create`, `newChatRoute` and `setNewChatRoute`, `fork`, `list`,
`submit`, `respond`, `interrupt`, `command`. Selecting sends no command. A streamed delta replaces the whole state, so `stateFields` and `viewFields` (`createSnapshotFields`, `snapshot-signal.ts`) give each field its own signal, bumped only when the field holds another value: the composer, its pickers, the panel's body, the dock's host and the conversation pickers read the fields they show and re-run nothing for a delta that changed only `messages`. The chat's context (`ChatProvider`) passes the binding's `stateFields` as `fields`, and a host without them gets a memo per field (`helmStateFields`, `state-fields.ts`). The summary card's header reads its icon and times through one memo, and a tool row reads the props of its collapsible and trigger through memos, so a delta that leaves them alone re-applies none.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_AGENT_CLIENT_UNAVAILABLE | The remembered provider selection is invalid: `invalid-selection`. |
| KST_HELM_CLIENT_UNAVAILABLE | Pi cannot start: `client-missing` (the pinned Pi is missing from the install, or its process cannot be spawned). |
| KST_HELM_COMMAND_REFUSED | Command refused or transition unconfirmed: `not-allowlisted`, `malformed`, `oversize`, `context-stale`, `transition-busy`, `hydration-failed`, `session-not-found`, `navigation-failed`. |
| KST_HELM_ATTACHMENT_REFUSED | A message's images or files refused before anything reached Pi: `owned-conversation`, `slash-command`, `no-vision`, `images-blocked`, `conversation-images`, `chat-question`. |
| KST_HELM_ATTACHMENT_UNREADABLE | An attachment read refused: `count-mismatch` (an image id of a message Pi dropped an image from), `duplicate-session` (two session files carry the conversation id). |
| KST_HELM_SESSION_ENDED | Pi exited or stopped answering; absent when the exit was requested. |
| KST_HELM_SETTINGS_FAILED, KST_HELM_SETTINGS_STORE_FAILED | Providers operation refused, with a closed reason (`HELM_SETTINGS_FAILURE_REASONS`); system fault: Pi's settings store or configuration call failed (`store-unavailable`, `operation-failed`). |
| KST_PROVIDER_SESSION_IN_USE | Provider session in use by another process. |
| KST_HELM_TURN_INTERRUPTED | A turn was interrupted by a service restart. |
| KST_RESTART_CONFIGURATION_INVALID | Restart refused: configuration invalid. |
| KST_AGENT_RUNS_ACTIVE | Restart or reset refused: a turn is running and `endRuns` is not set. |

The configuration and reset codes KST_CONFIGURATION_CHANGED_ON_DISK, KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY, KST_STARTER_RECORD_UNUSABLE, KST_RESET_INCOMPLETE, KST_NO_RESET_PENDING, KST_RESET_MANAGED_DATABASE and
KST_RESET_AUTH_CONFIGURATION_UNREADABLE are [Project](project.md#diagnostics)'s.

## Rules

### Mounting and failure

- Helm is not project source. The generated root and panel are outside `src/`; authoring tools
  cannot reach them, and eject writes no generated root.
- The embedded panel shares the application's runtime, router package, catalog instances and
  server-operation transport. State inside project contexts is not reachable from it.
- A gate refusal publishes nothing; the running application and panel continue.
- A failed candidate install rolls back to the last good release; its panel continues.
- A render error escaping component containment after mount reaches the root's `Errored`: the fault
  port reports KST_UNCAUGHT_REACTIVE_ERROR (KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER when no slot owns it) and the panel continues. During the first mount the boundary rethrows, so
  boot reports KST_CLIENT_REVISION_DELIVERY_REFUSED `evaluate` and the shell keeps the last good release.
- An error thrown under `HelmPanel` stops at the panel's own `Errored` around it, not at the project's boundaries, so the application keeps rendering (one in `EmbeddedPanel` itself, outside that `Errored`, still reaches the root slot's boundary). The panel instance is disposed, its portals (the dock) with it, and its place shows `Studio stopped: <message>. Reloading the page tries again.` with a Reload page button (`panelStopped`). The error is logged once (`console.error`) and reported once through `fault(error, "panel")` as KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER, a system fault naming no slot and marking none failing; an island's panel has no fault port and only logs.
- With no application running (first boot failed, or `rollback-failed`), the standalone panel runs.
  One panel shows at a time: the UI stylesheet hides `[data-helm-standalone]` whenever
  `[data-helm]`, `[data-programs]`, the footer's status slot or `[data-helm-dock]` holds another element child.
- A shell panel's first render waits for the document's hydration to end
  (`documentHydrationPending`), because shell and application share one Solid.
- An application image retained across `karst upgrade` keeps its own partition, so that page holds
  two Helm copies until the image is replaced.

### Pi children and conversations

- Conversations live in the project store `.karst/state/conversations/` (Pi's `--session-dir`). Pi
  session file paths stay in the service; the browser selects by session id.
- One live Pi session owns a provider conversation. A competing claim refuses with KST_PROVIDER_SESSION_IN_USE; the
  browser lists a terminal-owned conversation as in use.
- Subscribing to a stored conversation without a child shows its session file as `get_messages` would (`shownMessages`), with its context usage, and starts nothing; nothing lists the store for a Helm chat the service minted until Pi first launches on it (`unlaunched`).
- A child keeps running while any client subscribes. After the last subscriber leaves, it stops once
  its turn settled; a running turn continues after its tab closes.
- A client without a stream or request for 30 s is forgotten with its subscriptions.
- `stop` ends the conversation's child and clears its host queue; shutdown ends every child.
- A turn running at service exit leaves a run marker in `.karst/state/browser-helm-runs.json`
  (`{revision: 1, active, queued?}`, at most 256 ids and 140,000 bytes, written through a synced
  temporary file, a rename and a directory fsync). On restart the service replays nothing: the
  conversation reports KST_HELM_TURN_INTERRUPTED and starts only when asked. An invalid or oversized marker file
  fails service startup with an uncoded error. After one failed marker write every later marker
  change fails until the service restarts: a `prompt` refuses KST_PROJECT_HOST_OPERATION_FAILED `session-state-failed`, and a
  turn start or settle that Pi reports ends its child with that diagnostic.
- Each Pi turn writes exactly one activity `note` when it ends (`component: "agent-turn"`, level `info`, so the log
  only) with a `TurnRecord` (`helm-turn-metrics.ts`) as its `detail`; counting and writing it never affect the turn. A
  turn runs from `agent_start` to `agent_settled` or Pi's exit; another `agent_start` before it settles (a retry or a
  continuation) stays in that turn, and a prompt that started no turn writes nothing. The record holds the conversation
  id, the model, start and wall time, `continuation` (its number among its request's automatic continuations, 0 for
  none), assistant messages, tokens, cost, retries, compactions, calls by tool name, `renderedSaves` (saved results per
  `rendered` outcome, all four, 0 for none; one without the field counts in none) and `evidenceWaitMs` (the
  [render evidence](#render-evidence) waits begun in the turn and ended before its record, summed); never prompt,
  source, tool argument, tool result or provider error text. A call's `failures` means Pi reported it as an error; its
  `refused` and `drafted` mean a successful result whose `structuredContent` has that `status` or `outcome` (a
  draft-only turn also ends `drafted`, so that count is not a count of rejections). `outcome` is closed: `finished`,
  `error` or `aborted` from the last assistant message's stop reason, `no-reply` when Pi settled without one, and
  `session-ended` when Pi exited first, with `exit` holding the exit code, the signal, whether the service asked Pi to
  end and any diagnostic code.
- The service asks Pi `get_session_stats` once its context is hydrated (attach and every tree transition), on
  `agent_settled`, after an accepted `set_model` and on `compaction_end`, and publishes `context-usage-updated`: Pi's
  `tokens` and `contextWindow`, or null when Pi reports none or `tokens: null` (after a compaction, until its next
  response). Only the latest ask for the current session applies; a malformed answer is an `unknown-pi-event` notice and
  null. A pending ask holds back no transition, Apply or stop. `autoCompactAt` is `contextWindow - reserveTokens` while
  Pi's automatic compaction is on, else `off`, as Pi's own `SettingsManager` resolves them for the model over the files
  the child reads, without Pi's file lock (`readPiCompactionSettings`); a file unreadable, empty or malformed, or an
  invalid value, is `unknown`. Only a read that worked is kept.
- A stored conversation shown without a child has a `contextUsage` too: `sessions.read` runs Pi's own `getContextUsage`
  over the file's current branch and recorded model, with Pi's saved catalogs. It is null where Pi reports none, for an
  unknown model, a refused figure or a catalog read over 3 s. It stays until a started child's Pi answers; that answer
  is for the launch's model when Pi cannot run the recorded one. Compact now starts the child first.
- The host queue is stored durably: its count beside the run markers, its sends' text and attachments in
  `.karst/state/browser-helm-queues/` (one file per conversation, atomic write). After a restart the stored view shows
  the queue, which does not start by itself: the conversation's next command starts its child, and the queue runs in
  order once that command settles; a new `send` waits behind it. A dequeued send leaves the stored queue only when its
  turn owns it (Pi's run marker, the classifier turn or context selection). A queue file that cannot be read is reported
  as lost, with the recorded count. A failed queue write removes the stale file.
- After a restart or reset is taken, every command refuses KST_HELM_COMMAND_REFUSED `transition-busy`.
- Settings saves change project files and restart no child. A child launched under an older
  configuration revision reports `pending-apply`; Apply restarts and verifies that one child on its
  exact saved conversation, or leaves it `repair-required` (KST_HELM_COMMAND_REFUSED `hydration-failed`). Apply
  refuses KST_HELM_COMMAND_REFUSED `transition-busy` while the child has pending work or no longer owns its
  attachment, and `session-not-found` when the conversation is not persisted uniquely. While Apply
  runs and until one succeeds, `start` and `prompt` refuse KST_HELM_COMMAND_REFUSED `transition-busy`.
- `navigate_tree` and a `/karst-tree <id>` prompt run the reserved extension command and require a correlated outcome
  and a verified leaf. Prompts beginning with `/karst-classifier-record`, `/karst-page-record` or `/karst-continuation`
  refuse KST_HELM_COMMAND_REFUSED `not-allowlisted` (only the service's own continuation sends the last), and
  `get_commands` leaves those three out, so the composer's `/` menu never offers them.
- A project conversation's prompt that starts a turn (from the panel, an app's send, a classifier handoff or context
  selection) first records the latest accepted revision (`latestAcceptedRevision`: authoring's `history.accepted()`, not
  the served head, which lags it during a delivery) through `/karst-page-record {token, revision}`, a `karst-revision`
  custom entry `{acceptedRevisionId}` outside model context, without a tree refresh; a fork's branch keeps earlier
  records. A program conversation, a prompt Pi queues behind a running turn, steer, follow-up and a continuation record
  none. No revision, a failed read or a record that does not land sends the prompt without one, so that message has no
  record of its own; the panel uses a record only when exactly one user message takes it as its nearest.
- A fork is a new conversation with its own child; the parent stays available. A parent without a live child starts one first, as a Send does, and the request's context token carries over when the start shows the same leaf; the parent's child must then be idle and `contextReady` (else KST_HELM_COMMAND_REFUSED `transition-busy`); a program conversation refuses KST_CONVERSATION_COMMAND_REFUSED. The service branches the parent's session file at the entry itself, above the message's own `karst-revision` record and any system message Pi saved after it, and sends Pi no `fork`. The new index row copies the parent's owner (a terminal parent's fork is a development chat), instruction set (a terminal parent's fork takes the project's), route, instructions and policy, without a name, and the creating client is subscribed. A named parent's fork is named `<name> (fork)` through Pi (`forkName`, `giveName`, which waits for no settle), a name application chats list too when their row has none; an unnamed parent's fork stays unnamed. A fork whose start fails leaves neither its branched file nor its row.

### Karst keys

- `karst-keys.ts` keeps a Pi profile's Karst keys in order in `karst-keys.json` beside `auth.json`
  (0600, renamed into place; backups leave both out, Reset keeps both); the active key is the
  `karst` credential, set by Pi's API-key login, cleared by its logout. `karst-keys`,
  `add-karst-key` and `remove-karst-key` answer rows without keys, balances read by `GET
  /api/v1/key` (10 s; 401 or 403 is `refused`), first making the first key with balance active if
  none is. An add writes the list, then the credential; a remove the credential, then the list,
  refusing `karst-key-unchecked` rather than log out with a balance unread. Writes hold the
  configuration lock and mark no Apply (Pi reads `auth.json` per request); a failure after one is
  `unknown`. Generic lists leave `karst` out and its `start-login` refuses `karst-key-login`. A Karst key link, `https://<host>/#karst-key=<key>` (`karstKeyLink`; `scripts/karst-keys.mjs create --link <base>` prints one), adds its key with no prompt. First in `startProjectBrowserDocument`, `followKarstKeyLinks` takes the fragment's `karst-key=` parts out of the address with `history.replaceState`, keeping its other parts, before any application module runs, and holds the key in page memory on a `Symbol.for` global; a link opened later in the same tab (only the fragment changes) reaches no later `popstate` or `hashchange` listener and reloads the page, whose start takes it, and page events record every address without the key. The chat panel takes the key once (`takeLinkedKarstKey`) and, after the launch read settles, adds it on the studio setup's connection (`addLinkedKarstKey`), so it connects Karst as an add in the settings does; a toast says "Karst key added" with the keys' summary, or "Karst key not added" with the refusal and a one-use Try again unless the refusal is final (`karst-key-refused`, `-wrong-workspace`, `-management`, `-list-full`). On a page whose chat panel never mounts, the key stays in page memory unread.
- A `karst` reply failed 402 or 403 with `limit_source` `openrouter_key_limit`, or 402 "can only afford N" tokens with N
  under 1,000 or none (`karstKeyExhausted`), switches at the settle to the next key with balance unless the store
  switched since its `turn_start`; that 402 with a larger N keeps the key, and Karst's extension caps the re-run's
  request at 90% of N. Then `karst_retry` drops the reply from context and re-runs it by an empty hidden
  `karst-key-retry` message. Until then `karst-key-switch` keeps `connection` `running` and sends wait in the host
  queue; a prompt or run started meanwhile drops the re-run, a cancel, stop or abort ends it (after `karst_retry`, a
  cancel also sends Pi `abort`: the re-run stops at its start), and `switched` announces `host:settings-changed`. A switch and a cap each re-run a request once until a reply answers; a repeat, no or unread
  balance, or a refused re-run ends the turn with `command-refused`, else the line reads "Retried with the next Karst
  key." or "Retried with a lower output limit."

### Typing into a question

Pi takes a steer only after a tool result, so a steer sent while `await_program` or `ask_questions` holds its call would
wait behind it. A message typed while the conversation's chat-placement question is open answers that question instead:
the call returns `replied` with the message as Pi would have received it, page context and application nodes included
([Catalog](catalog.md)), and Pi receives nothing (`helm-session.ts`). A streamed call's preview question is not such a
question: typed text passes to Pi while it is open, and only `answer_preview` answers it.

- A queue-mode `send`, or one with no turn to join (a generation run's), answers where the service
  would queue it (`sendAdmitted`). A send queued before the question opened stays queued.
- A `send` with `whileRunning` joins the held turn as `steer` or `follow_up`. `steer` and `follow_up` answer at the
  dispatch boundary, after the page context is kept, and reply `{disposition: "handled"}`, so a joined send reports
  `queued: false` and the panel shows no "Message queued". The sender becomes the turn's origin. `prompt` never answers.
- Authoring alone decides a program's runs and viewers' claims, in one table (`beginTurn`). A command that would drive a
  program conversation claims the program while it runs, except reads, `cancel` and replies to the run; the child keeps
  the claim until the conversation settles. A claimed run refuses the claim KST_PROGRAM_GENERATION_REFUSED `busy`; a
  refused send queues until the run's `release`. Stop there cancels the run in authoring, then the child clears its
  queue. Helm's record of a run's `hold` queues sends, refuses joins and keeps the child from retirement; a `steer` or
  `follow_up` passes while the run's chat question is open, beside replies to its classifier question; one taken after
  another tab answered refuses KST_PROGRAM_GENERATION_REFUSED; a send replies to a run that began waiting meanwhile. The
  runner reaches the held child by program id (`programChildRequest`): data, the child's state in each answer, and
  `turnsIdle` the last Pi error since `hold`.
- The question registry is authoring's (`program-questions.ts`). Helm offers a message as a reply only while its copy of
  the conversation's open questions (`helm-mirror.ts`, kept from the authoring event port) shows a chat question. The
  reply is a request: authoring checks the question is open and records it in one step. Helm awaits that answer as the
  message's last `await`, so the text reaches the question or Pi, never both: refused (the question closed), the message
  goes on; a `send` whose ticket a `cancel` overtook meanwhile refuses KST_SEND_CANCELLED, a panel `steer` or
  `follow_up` reaches Pi. Dialog, workspace and named questions take no typed answer.
- A waiting `data_update` or `data_remove` call's `row-hold` question is a chat question: a typed message declines the
  hold and the call returns `declined` with the message as `reply`. Its card's Decline is the question's `cancel`; a
  confirmation (the card's or `karst confirm`) closes it with the confirmation's outcome. It opens no dialog.
- A `cancel`, `abort` or `stop` ends all the conversation's questions as soon as it arrives (`abortConversation`, posted
  to authoring ahead of any later reply), as their aborted calls would, so a message sent after a Stop is queued or
  delivered as usual rather than lost as a reply to a cancelled call. A reply sent before the Stop stays the answer.
- An open `ask_questions` call shows the catalog `ChoicesForm` in a question bubble in its tool row (no card in an
  expanded activity row), which reads "Asking 2 questions…", then "Asked 2 questions" (", skipped"); `await_program`'s
  reads "Asking with a program…", then "Asked with a program" (", cancelled"); a refusal or failed form, "Could not
  ask" ("… with a program") and its code. The bubble shows the summary until the question closes; then the completed
  call's row, folded or open, full or compact, keeps a list under its line (`QuestionResolution`): each question muted
  over its answers behind a check, "Skipped", or "Left to the defaults". Focus in the closing bubble moves to that
  list, or to the composer while the call runs. A typed reply reads "You replied: <text>" (`questionReplyOf`), compact
  too; a page-host dialog closes on its answer. Under Studio's shell an ask dialog (`asksInDialog`) holds a `chat`
  question's form no chat view shows, a `dialog` one always and a `workspace` one while the Chat tab hides; "Answer
  later", Escape or a click outside closes it, not the question, for the page's lifetime.

### Transport

- The conversation routes are served before the first promotion and while a release is held. A
  request that arrives while the service is still opening waits until its Helm port is bound
  ([Client delivery: Gateway](client-delivery.md#gateway)).
- A command body is bounded by 32 KiB without its page context, application nodes and attachments
  (its references count). The whole body is bounded by `HELM_COMMAND_BODY_MAX_BYTES`: that, the
  256 KiB page-context bound, four images at their bound, the files' budget, and four attachment
  frames, each 64 bytes of keys plus a 255-byte name at 6 JSON bytes a byte. Over either: `oversize`.
- `prompt`, `steer` and `follow_up` carry `images` (`{type:"image", mimeType, data}`) and `files`
  (`{name, text}`); `send`'s exact decoder refuses both as `malformed`, so the host queue never
  holds image bytes. An image is PNG or JPEG: valid base64 whose bytes start with the format's
  signature, at most 1,500,000 characters. A message holds at most 4 attachments; its files' texts
  share 128 KiB counted as `JSON.stringify` UTF-8 bytes; a name is 1 to 255 UTF-8 bytes and one
  path segment: not `.` or `..`, and no `/`, `\` or NUL. A list, when present, is non-empty. A wrong shape is `malformed`, a passed bound `oversize`.
- The composer adds no image or file whose prepared content its draft already holds, whatever its name, and says so
  (`joinAttachments`); a draft with no free slot says its limit instead. A restored send and a moved draft keep theirs.
- Pi receives a message's images as its own `images` and, after the other host blocks, a `<karst-attachments>` block
  (`packages/chat/src/attachments-block.ts`): a note, a line per image in order (`- image <n> <mime>[ <w>x<h>] id <id>`,
  the size from the PNG `IHDR` or the first JPEG frame header), then a line per file
  (`- file id <id> <bytes> bytes /attachments/<id>/<name>`), the name one line (each run of control characters, U+2028
  and U+2029 a space) with host tags neutralised. Ids are 12 random hex characters, minted where the message reaches Pi,
  so a prompt routed through context selection is listed once. The three host blocks follow the message in a fixed
  order: `<karst-context>`, `<karst-page-context>`, `<karst-attachments>`. `withoutHostBlocks` first peels the trailing
  run of Pi's `[Image ...]` hint lines that Pi appends when it drops or converts an image.
- Before Pi gets a message with files, `/karst-page-record {token, attachments: {files: [{id, name, text}]}}` writes one
  `karst-attachments` custom entry outside model context. A record that does not land refuses the message
  KST_PAGE_CONTEXT_NOT_RECORDED `attachments-record`, and nothing is sent. An image id names the image at its position
  among the message's image blocks only while the message holds as many as its block lists (`listedImageIndex`); after
  Pi dropped one, every id of that message is `count-mismatch`.
- KST_HELM_ATTACHMENT_REFUSED refuses a message's attachments before anything reaches Pi, the draft kept. On arrival:
  `owned-conversation` (a program or application chat), `slash-command` (the message starts with `/`), `chat-question`
  (an `ask_questions` question is open; checked again where the message reaches Pi, before its files are recorded and,
  for a steer or follow-up, after). An open classifier question refuses KST_CLASSIFIER_ANSWER_REFUSED
  `attachments-question`. For images, after Pi started and before any classifier or context selection call: `no-vision`
  (Pi's raw `get_state` model lists no `image` input), `images-blocked` (Pi's `images.blockImages`, read through the Pi
  service's `settings.blockImages`; a settings file that cannot be read refuses KST_HELM_COMMAND_REFUSED
  `hydration-failed`), and `conversation-images`. Files need no model check.
- The attachment read routes answer from Pi's session file, which keeps a message's attachments as sent; Karst keeps no
  copy (`helm-attachment-read.ts`, `HelmSessionSet.readAttachment`). The file is the live child's `sessionFile` when a
  child holds the conversation, else the one file in the conversation store named `*_<id>.jsonl` whose header carries
  the id; a second one refuses `duplicate-session`. A read parses only the lines holding its timestamp or id, and an
  image only from a `role: "user"` message, so a tool result or assistant message sharing the timestamp is never read.
  Two user messages with different images at one name answer 404, never a guess. An id names a file of a
  `karst-attachments` entry, or an image through its message's `<karst-attachments>` block and `listedImageIndex`
  (`count-mismatch` refused); the file route reads only `karst-attachments` entries, so an image id there is never
  found. A fork's file holds its parent's earlier entries, so a fork reads their images and files too. `/attachments`
  and the file route hold every file the session file keeps: abandoned branches, a steer cleared before delivery, a
  message refused after its files were recorded, and in a fork the fork-point message's files, whose message and images
  the fork does not hold. The routes take the conversation guards: a client id (403), `GET` only (405), no query (400),
  a canonical id that passes `ownConversationIdV1`, decimal integers without leading zeros and a minted attachment id
  (`parseConversationAttachmentPathV1`; else 400 `helm-attachment-refused`). A row the caller does not reach
  (`conversationsReachedBy`) reads as an unknown id. Nothing found is 404 `helm-attachment-not-found`, a live chat whose
  file Pi has not written yet and an image id on the file route included; a refusal is 409 with its diagnostic. A file's
  listed path resolves in Karst's `bash` ([Authoring surface: bash](authoring-surface.md#bash)). Every 200 answer
  carries `x-content-type-options: nosniff` and `cache-control: private, no-store`. A read that throws is 500
  KST_RUNTIME_OPERATION_FAILED without the error's text, which names a path.
- The agent saves an attachment into the project by its listed id with `attachment_save` ([Authoring surface: Attachment
  save](authoring-surface.md#attachment-save)), granted only to Helm's own chats. `HelmSessionSet.attachmentBytes` reads
  it through the lookup by id above, in the conversation `conversationForAttachment` finds for the calling agent
  attachment: an image block's decoded bytes or a file's text as UTF-8. No other conversation's attachment resolves.
- The conversation image cap is 80 images and 24 MiB of image base64 over the whole tree
  (`helm-conversation-images.ts`): the raw `get_tree` reply's image blocks, sized by `dataLength`, plus the images
  forwarded to this Pi and not yet written, those totals read before `get_tree` is sent, so a message Pi writes
  meanwhile counts at least once. A forwarded message counts from the write until its user `message_end`. Pi's reply
  refusing it by its id withdraws it; a timeout or an id-less reply leaves it counted until its `message_end` or Pi's
  exit, which errs safe. An `agent_settled` with both queues empty drops every one Pi accepted, not one still awaiting
  its reply. A `clear_queue` (also the one `cancel` sends) drops nothing while Pi has a run (the connection is
  `running`, or a prompt or turn is offered or observed): Pi takes a steer off its queue with a `queue_update` without
  it, then normalises its images before its `message_start` and `message_end`, so a `clear_queue` in between does not
  stop its delivery; one it did clear counts until that run's settle, which errs safe. With no run it drops every one Pi
  accepted, as that settle would: Pi delivers queued messages only inside a run, after its `agent_start`. A
  `queue_update` drops nothing either. Pi's exit drops all, and another session's do not count.
- After `set_model`, and after a start, a chat whose transcript holds an image gets a `notify` warning when the selected
  model lists no `image` input: `<provider>/<id> cannot see images; it gets a placeholder instead.`
- A resumable cursor inside the 512-record ring (`HELM_SEQ_RING_SIZE`) replays the records after it.
  Any other well-formed cursor gets a fresh snapshot. A malformed cursor header (over 256 entries,
  an entry not `<id>=[<incarnation>.<seq>]`, an invalid, non-canonically encoded or repeated id)
  refuses the stream with 400 KST_HELM_COMMAND_REFUSED `malformed`.
- A client's new events stream ends its previous one.
- An id the service cannot serve is dropped from the set with one `unavailable` frame.
- The browser treats 45 s without a byte as a dead stream and reconnects with its cursors.
- History status rides the conversations stream. The channel reads `PAGE_STREAM_FETCH` on each
  events request only; subscriptions and commands use its own `fetch`, as events do without it.
- No provider credential enters Karst configuration, state, SSE or logs. Pi keeps credentials in
  its own store; Helm reports only credential state (`saved`, `ambient`, `none`, `unknown`).
- Settings login events are private to the initiating client. Secret answers go only to the pending
  Pi auth callback and never enter `HelmState`, SSE or logs. A select prompt (`SettingsLoginEventV2`) carries one or more options, each with its Pi id and label, and no other prompt carries any; its answer must be one of the ids, and Helm sends a select nothing else.

### Reducer

- `reduceHelm` is pure. The service applies every relayed input in relay order; a browser starting
  from a snapshot and applying the same inputs reaches the same state.
- Message keys are `m<ordinal>`; part keys are `messageKey:contentIndex`.
- Deltas are provisional; `*_end` and `message_end` replace them.
- Tool parts join `toolCall`, `tool_execution_*` and `toolResult` on `toolCallId`. Status only
  advances: `pending → running → completed | error`. Nested executions nest under their exact
  parent; a persisted summary without a child result is shown as summary-only.
- An assistant message ending `aborted` or `error`, or Pi exiting, moves pending and running tool
  parts to `error` with an interruption. Nothing stays running after Pi is gone.
- A failed message stays in the session file. Once a run starts, Pi has written the user message, then an assistant
  entry with `stopReason` `error` or `aborted` and its `errorMessage`. A prompt, steer or follow-up Pi refuses before
  that (no model or credentials, compaction running) writes no message entry, so the service records a
  `karst-failed-message` custom entry outside model context through `/karst-page-record`:
  `{command, message, chars, error}`, with `message` cut at 64 KiB characters of `chars` and `error` Pi's reply. A
  record that does not land is a `notify` warning; Pi exiting leaves none.
- Unknown, malformed or unmatched Pi records append an `unknown-pi-event` notice; none is dropped. The exception is
  reserved acknowledgements: `notify` requests prefixed `karst-tree/1:`, `karst-classifier-record/1:`,
  `karst-page-record/1:` or `karst-continuation/1:` are consumed by the session and never reach the reducer. One whose
  JSON does not parse names no token, so every waiter of its kind fails at once: a record with
  KST_CLASSIFIER_TURN_NOT_RECORDED or KST_PAGE_CONTEXT_NOT_RECORDED `not-acknowledged`, a navigation with
  `navigation-failed`. With no such waiter it appends an `unknown-pi-event` `malformed` notice.
- Notices are a ring of `HELM_NOTICES_MAX` (100). Bounded strings are cut to their wire bound.
- `nextSteps` changes only through `next-steps-updated` (at most three `{label, prompt}`, label at most 32 characters,
  prompt at most 200), and the reducer empties it on every `replace-conversation` and when a classifier turn starts.
- `contextUsage` (`HelmContextUsageV1`: `tokens`, `contextWindow`, `autoCompactAt`) changes only
  through `context-usage-updated`, and the reducer empties it on every `replace-conversation`. Pi's
  events and its exit leave it alone.

### Panel and composer

- The conversation list is the project catalogue: Helm chats, application chats and program
  conversations with their busy, in-use, interrupted and persisted states, less any row a signed-in
  caller does not reach ([Accounts](accounts.md#conversations)). Program rows come from serving's copy of the program conversation links, read from the generation records at startup and updated on each link, so an edit made to those records outside the service shows only after a restart; when startup cannot list the records (KST_PROGRAM_GENERATION_REFUSED), no program rows are listed.
  Controls follow the selected conversation's policy. Helm lists it on open, reconnect, a selection or session change, and the selected chat's first message, so a new chat's title becomes that message (`conversation-rows.ts`); until then it reads "New chat", never its id, and such rows differ by their detail's time. The picker (`conversation-picker.tsx`, its keys `menu-search.ts`), opened from Studio's conversation bar or the dock card's chats horn, opens on its search field, whose row holds New in both; typing always edits the search (a letter typed on a row goes back to the field), ArrowDown goes to the rows and
  the arrows move between them, and Enter with a query opens the first match. The selected row
  carries Rename (`set_session_name`), also while the chat's Pi has not started: the rename starts it, as a Send does, and Delete (`delete_conversation`, not on a program's row), confirmed in the row, each failure shown under its form; the panel blocks Rename as a version change (`transitionBlock`) and Delete only for what the service refuses (`deleteBlock`). A row on instruction options other than the project's carries them (`HelmSessionRowV1.instructionSet`, a list) and its detail reads `Instructions <titles>` (`rowDetail`, titled as the picker's tooltip from the last launch reply, an option the reply no longer lists by its own title). While the catalogue names `setAside`, the conversation bar shows one muted status line per row (`setAsideText`: "<label> could not be read and were moved to <folder>."), its reason under Details; it survives a reload until a new Helm chat's first send after a list named it ends it.
- A conversation's versions are the tips of its Pi tree plus its current leaf (`conversation-versions.ts`): each names its latest user message, counts its user and assistant messages and marks the current one. The Versions menu beside the picker shows when there are two or more; picking one sends `navigate_tree` to its tip.
  Under each user message on the current path (matched by Pi's message timestamp, which tree entries carry as `messageTimestamp`) are Rewind and Fork: Rewind sends `navigate_tree` to the message, which moves the leaf to its parent and returns its text to the composer; Fork does the same in a new conversation. They sit in a tab under the bubble that shows under the pointer or the focus and stays 250 ms after the pointer leaves. Studio's log and the dock card's both show them. Rewind asks first unless "Don't ask again" was checked (`karst.helm.skip-rewind-confirm`, per browser). On a project chat (`restoreProject`: a Helm or application chat, not a program's), when the `karst-revision` record between the message and the previous user message (`rewindRevision`; a record that is two messages' nearest, as after a rewind and a failed record write, counts for neither) names a revision other than the history status's latest, Rewind's confirmation and Fork's, which asks only then, show "Also restore the project to before this message", unchecked, even when "Don't ask again" is set (`openConfirmation`). Opening reads `read_history` back to that revision (`readRevisionsTo`); until it answers the checkbox is disabled, and a revision it does not list, or one with nothing after it, hides the checkbox (`restoreOffer`). Its line says "Reverts N revisions." (the newest entry's sequence minus the record's); Fork's says "in every chat". Checked, the restore runs first, through History's restore runner, planned against the newest revision read, and its confirmation opens in the one dialog the panel mounts; while it and the move run, every Rewind and Fork waits. Only an `accepted` or `unchanged` restore sends `navigate_tree` or `fork` (`restoreThenMove`). A refused restore is an error toast and a cancelled one is silent, and neither sends anything else; a refused move after an accepted restore is one toast naming both, and a move whose answer was lost (a transport failure) is named unknown. Database rows are not rewound. A chat shown without Pi (a stored chat not yet started) offers them too: the command starts its Pi first, as a Send does, and keeps the view's context token when the start shows the same leaf. While the conversation is working, a terminal holds it, its context is not ready (unless its Pi ended, which the command restarts), or restored text, a question or a queued message waits (`transitionBlock`), these controls say why instead of acting; a refusal shows as a toast. Rewind and Fork return text only: when the message carried attachments (its image blocks, or as many as its attachments block lists, plus its files), a warning toast says "N attachments were not restored: attach them again." (`restoreNotice`).
- Selection is per tab and kept in `sessionStorage`; an opener-created tab does not inherit it. Each selection is also kept per browser (`karst.helm.last-chat.v1`, `localStorage`; New chat keeps it). A page with none selected looks once, when the replay route answers (a failed read waits for its retry), the rows are read and a selected chat's first snapshot arrived (`replay-mode.ts`): with a replay, `replayOpening` decides; with none, it selects that last chat while it is listed, else the Helm chat last modified, else none, which shows a new chat (`fallbackOpening`, `selection.ts`). A later New chat stays.
  A reload selects the stored conversation at once. Until a selected conversation's first snapshot
  arrives in this tab (`loading` in the binding's view) the picker reads its row's name, else
  "Loading chat…", the log shows a spinner (`CenteredLoading`), the model picker "Loading model…",
  and the composer keeps typed text in that conversation's draft but neither sends nor starts Pi;
  text typed meanwhile starts Pi once the snapshot arrives. A transient failure (a subscribe
  timeout, a broken sequence, a system fault) shows centred in the log under the spinner while
  loading continues. A `session-not-found` refusal (an unavailable frame or the subscribe reply;
  never requested again) forgets the selection: Helm shows what it shows with none stored, and the
  chat's draft stays under its id. Any other refusal is transient. A chat handoff that arrives
  meanwhile is decided when the snapshot arrives. While no provider has a credential (saved or
  from the environment) and a model, the setup (`connect-provider.tsx`) is the dock's Connect tab ([Dock](#dock)), and, while no replay plays, each
  composer's place shows Connect's card titled "Connect a model to continue" with Replays (where offered) and Connect (`ConnectPointer`, in `ConnectComposerPlace`), each bringing its sub-tab forward as it selects Connect and expands the dock; Studio's, while the dock is not shown, opens Studio's AI tab (`requestOpenProviders`). Studio holds no setup. Its sub-tabs sit in the dock's strip (`ConnectStripTabs`): Replays where karstbox offers replays, first and in front until the person picks a sub-tab or presses or focuses something in one, so replays listed late never hide a running sign-in (`connectSubTabs`, `connectSubTab`), then Sign in, API key and Karst; `ConnectPanel` under them shows the front one's line (a sentence of its own, centred, 16 px, in the foreground color at 80%) and body; over a method sub-tab where karstbox offers replays, a card like Connect's (a play tile, "Watch a replay" over its line, Replays, which brings the Replays sub-tab forward), then the line and body (Sign in's and API key's provider list at least the panel's height, its rows compact, 44 px at least, and growing alike: `ProviderList` `fill`; while a sign-in card is open its rows keep their own height), a method's under a "Watch a replay" bar with Replays, which brings the Replays sub-tab forward, while replays are offered. Sign in and API key
  list the providers offering that method (`connectProviders`): first their defaults whatever they serve, OpenRouter, Anthropic, OpenAI Codex, GitHub Copilot and xAI for Sign in, Anthropic, OpenAI, OpenRouter, Vercel AI Gateway and TypeSafe for API key (`CONNECT_PROVIDERS`; TypeSafe's key serves only the classifier, so saving it leaves the login required), then any other only while it serves the agent; their triggers carry Lucide's `log-in` and `key-round`. The Karst sub-tab, its trigger the favicon's hills (`KarstFaviconIcon`: the three hills over their faded reflection, in `currentColor` shades, no tile), shows in karstbox or while `KARST_TAB_OUTSIDE_KARSTBOX` holds (on until the tab becomes karstbox-only; `connectTabs`), its panel, centred and up to 768 px wide so a whole key shows, a plain text Karst key field with Add key beside it (under it below 640 px), the refusal under them (`karst-tab.ts`, by the diagnostic's `reason`), and the saved keys, each with its label, balance (`karstBalanceText`) and Remove, read each time the tab opens ([Karst keys](#karst-keys)); the AI tab's and Quick settings' Providers lists start with a Karst row (`KarstProviderRow`, each over its own Karst tab state; an add or remove in one announces `announceKarstKeysChanged`, so the others in view read again), its kind badges those of the snapshot's `karst` provider, its status the key count, the dollars left on the keys OpenRouter accepts and the refused count (`karstKeysSummary`), whose Add key or Manage opens the same block (`karst-keys-view.tsx`) under it, read each time the tab opens; an add that makes Karst run turns connects it as a sign-in does; the strip's tab list has a column per sub-tab, each label hidden below 640 px. The panel keeps one sign-in (`createConnection`), which survives the dock folding or hiding and a selection change; a sub-tab switch or a login no longer required ends it, a login required again resets the front sub-tab, and a page reload cancels it and the setup says so after the load. After its sign-in clears the login (its provider signed in with a model, `providerRunsTurns`), Chat comes forward in the dock and both
  composers return under "Connected to <provider>. New chats use <model>.", naming the current launch model, until the first send,
  Dismiss or a login required again. The service decides it (`providerLoginRequired`) and the launch reply carries it
  (`SettingsLaunchV1.loginRequired`), read through the page's launch store with the pickers and
  again on a settings change (`host:settings-changed`); a failed read keeps the last answer, and a
  reply from a Pi configuration the service could not read requires no login. Before the first reply the answer this
  tab kept holds, else the document's: natively it marks Helm's aside `data-helm-login-required` while no
  `PI_PROVIDER_ENVIRONMENT` name is set, `auth.json` holds no entry and no `models.json` exists (`noProviderCredentialSource`). A login saves no model. The model picker (`model-picker.tsx`, application
  chats' `<ChatModelPicker>` too) also reads "Loading model…" before the project's launch model has
  been read. Its pill reads the model and, muted, its thinking level in short form (`Opus · Med`).
  The level is left out at `off`, the only level of a model without thinking, and while the model is
  loading or unavailable. The list (Pi's `get_available_models`, or the settings catalogue before
  Pi) is read on the first open and again only once stale: after `host:settings-changed`, a
  reconnect, another conversation, attachment or shown model, a refused choice or a failed read. A
  stale open shows the kept rows and reads in place. An open without rows waits up to 200 ms before
  "Fetching models…": a popover that grows after opening leaves the row under the pointer hovered.
  Names come from model lists, cached per opener and shared by every mounted picker; an uncached
  name shows the id until a running chat's picker asks Pi (once per model), or, before Pi, the
  settings catalogue is read once the page is idle (once per page; never at mount, which would load
  Pi on the service). Before Pi, with nothing held, the start model and level show chosen: the
  stored conversation's, else the project's launch ones. The popover always
  lists the start and launch models; choosing it, or its own level, drops the held model. Off the Agent route (the route the chat's route picker shows, `chatRouteShown`), a Classifier section under the thinking levels lists signed-in providers' classifier models (`classifierRows`, `held-model.ts`, also the AI tab's Classifier model row), read from the settings snapshot on open, the saved one chosen (`classifierChoice`). On Classifier, then agent it shows only while the launch reply's `classifier` names a model (`SettingsLaunchV1.classifier`: the saved `classifier.json` model while a classifier provider has a credential, else null). A pick sends `save-classifier` with only the model changed, as the AI tab does, so it changes the project's classifier for every chat, then announces `host:settings-changed`. On Classifier only the popover holds only that section (no agent list, search, thinking levels or catalogue read), and the pill names the launch reply's classifier model with no level, or "No classifier model" when it is null.
- The route picker (`route-picker.tsx`, application chats' `<ChatRoutePicker>` too) is an icon
  button with an icon per route, and a route icon while no route is known.
  Its tooltip names the route and adds "set by the application" when the route is fixed; a fixed route shows muted with a lock badge and still
  opens the popover, whose options are disabled. The instruction picker (`ChatInstructionSetPicker`, `route-picker.tsx`) follows the route picker in Helm's composer (the panel's and the dock card's), except while the route picker shows Classifier only, while the launch reply (`GET /__karst/settings/launch`, `SettingsLaunchV1.instructionSets`: the project's selection, each option's id, description and group, and each group's title and empty choice) lists any option; it reads that reply when the picker shows, when the conversations stream reopens and on each opening, and drops a held selection the reply cannot compose. A new chat's picker shows before the stream connects, since it needs only that reply. The model, route and instruction set pickers read the launch reply through one page store (`launch-store.ts`): reads made while one is in flight join it unless a settings change (`host:settings-changed`) came between, so both composers' pickers make one request; the store keeps its last reply in this tab's `sessionStorage` (`karst.chat.launch.v2`), and a reloaded page's pickers show it until their read lands. A picker given its own `settings` channel reads through a store of that channel, which keeps nothing. Its popover (`InstructionOptionsControl`, `instruction-options.tsx`) lists each group as radios, its empty choice first, then the ungrouped options as checkboxes; each shows its title (`instructionSetTitle`, `settings-protocol.ts`: the id with spaces for hyphens and a capital first letter) over its description. The button's tooltip reads each group's choice, then each checked option, joined with " · " (`instructionSelectionTitle`: "Balanced", "Coder · Probing"). With no conversation selected, a selection is held as `newChatInstructionSet` (`use-helm.ts`), sent as the create's `instructionSet` and dropped after a successful create; the project's selection holds nothing. A selected Helm chat shows its selection (the page's create or change, else its row's) while it has no message, turn, pending send or sent message; the tab remembers, per chat, the selection its picker last showed (`sessionStorage` `karst.chat.instruction-set-shown.v2`), and shows that until the chat's state arrives and confirms or drops it, so a reload does not add the picker late; a change sends `set_instruction_set` with the new list and disables the popover's controls until its reply, so the next change starts from it; the command stores the list sorted on the row and restarts a started Pi on it, and refuses `context-stale` once the chat has a message, `malformed` for a selection the registry cannot compose and `session-not-found` without a Helm row. Application chats have none.
- Drafts, pending and failed sends live in the page's composer store per conversation. With no
  conversation selected, Send creates one, moves the draft to it and sends once its context arrives.
- While a start is held (the page's boot hold names KST_STARTUP_UPGRADE_HELD; [Project](project.md#service-lifecycle)),
  the panel's log opens with a notice (`HeldStartCallout`, `held-start-notice.tsx`; model `held-start.ts`): "The app is
  held: nothing is served until its source is repaired." and the hold's rows beneath it, at most 8. The shell publishes
  the rows its boot hold carries (`publishHeldStart`, `helm-document.ts`), a later hold replaces them and the open feed
  clears them, so the notice follows each new set of rows and goes when the hold lifts. A history-sourced hold adds a
  "Repair with agent" button; a folder hold shows none, since the person repairs the folder. The press sends
  `HELD_START_REPAIR_MESSAGE` as the person's own message: in the open chat while it has no messages (its pending sends
  and shown sent bubbles count as messages), else in a new chat it shows, and not while the open chat loads. While the
  new chat is created a later press does nothing; then, while the chat the message went to exists (selected, listed, or
  the list not loaded yet) and has a turn running or a send pending, a press only shows it. Once that turn ended, a
  press while the hold stands is a fresh one (`HeldRepairLatch`, page memory that the hold's end clears). A new chat's
  request that no send takes (an attachment still preparing) releases the latch. It goes through the composer
  (`requestComposerSend`, page memory both composers read): the message replaces the chat's draft text, picks and
  attachments, and the composer showing that draft sends it once the chat's context arrives, on the chat's route. A
  request no composer took is dropped when the hold clears (`withdrawComposerSend`). On `agent` the message reaches Pi;
  on a classifier route the classifier runs first and its catalog read refuses with the hold row, which
  `classifier-then-agent` hands to Pi and `classifier-only` shows as the refusal
  ([Classifier](classifier.md#leaving-the-bounded-path)). No turn starts without the press. The dock card shows no
  notice.
- A message sent while no turn runs shows at once as a muted plain-text bubble after each log of
  its chat (page memory) until a log grows or the send is refused; one sent mid-turn queues.
  The composer shows a row, with Restore to composer, only for a failed or unconfirmed send.
- Typing in a selected conversation whose Pi is not attached sends `start` (with a held model, the
  held-model sequence that Send shares), once until Pi attaches; a second start joins the running
  one, so Pi spawns once. A Send while the start runs waits for it and keeps the view's token. A
  refused start shows as an error toast, as every command failure does; Send still starts Pi itself. Typing
  in a blank chat creates its conversation once, moves the draft there as it selects it (caret kept) and starts Pi; Send joins a running
  create (page memory: one chat) and waits for the chat's context (`sendWhenEnabled`), showing "Starting…" meanwhile. Application chats do not start Pi on typing.
- The `@` picker (`composer-picker.tsx`, `composer-mentions.ts`) opens on `@` after the start or whitespace, hung from
  the input card's top edge. Its sections: Element on page (one row that runs the element picker; the element lands
  where `@query` was), Files (`source_list` with `match`, asked once typing pauses for 120 ms; the rows listed stay,
  ranked against the new query, until its own arrive), Components (`catalog_components`; in a blank chat Files and
  Components wait for the create typing starts, and say why it was refused) and Routes (the projection's route rows; the
  standalone panel has none and says why), each ranked (exact, prefix, word prefix, contains, description, then every
  query word in the name or description; folded for case and diacritics; a word starts after a separator or at a
  camelCase boundary; ties in source order) and at most 6 rows. The Element on page row leads a bare `@` and comes last
  under a query, so the best match is the active first row; under a query, while a source still lists and the element
  row would be first, the list shows "Searching…" (a status) and no active row, and Enter or Tab chooses nothing until
  an arrow (not a hover) reaches the element row. The picker keeps one `role="status"` element for its life and changes
  only its text ("Loading…", "Searching…", a failure, "Nothing matches.", or empty), so a screen reader announces each
  change; it mounts empty and takes its text a frame later. Arrows move, Enter or Tab inserts the row's chip over
  `@query`, Escape closes and keeps the text until the query or its place changes, and the list closes once the input
  lost focus and did not get it back within 150 ms; each request answers only its own query. Focus stays in the input
  (`aria-activedescendant`), which scrolls the active row into view; the list stays out of the tab order. A leading `/`
  lists Pi's commands (`get_commands`), and a chosen one replaces the text; that list too closes once the input lost
  focus for 150 ms.
- The composer refuses to send while `contextReady` is false or while a classifier turn runs.
- The composer is `@karst/chat`'s `ChatCardComposer`, which application chats share; Helm adds editor requests, the `@`
  and `/` picker and the blank-chat startup through its slots. While Pi runs a turn, the primary button is Steer;
  Follow-up is Alt+Enter or the item in the menu beside it, and Stop is its own button. The panel's chat controller
  answers a steer or follow-up as `queued`, unless it answered the open question, and the primary button then reads
  "Message queued" for 500 ms (`composer-acknowledgement.ts`); typing or Stop ends it, and a refused send shows none.
  Focus returns to the input after Stop, and after a send is answered unless focus left the composer. The composer card
  and the person's message bubbles share one fill, `--chat-message-fill` (Helm's, set in the UI stylesheet), else
  `background`. The dock card's composer stands on the screen's bottom edge, folded or not (`bottomEdge`): its card has
  no bottom corners or bottom border, and its bottom padding holds the safe area. While the dock floats (below) it keeps
  its corners and border.
- A full composer's Additional settings hold "Agent can use the app" (`ChatAppUse`, `chat-picks.tsx`) below "Include page context": on by default, kept per draft as `ChatDraft.appUse: false` as that switch is (moving a draft keeps a switch off from either side), read when a message is sent. While it is off each message carries `appUse: false`, and the [app requests](#app-requests) of the turn it starts refuse `app-use-off`; a chat without the switch (a compact composer) sends the default. The tools stay in the roster either way.
- The composer's context ring (`context-usage-meter.tsx`, rules in `context-usage.ts`) stands before the mic, Stop and
  Send in a full composer. It shows only `contextUsage`, never an estimate: it is absent while that is null and while
  the chat follows `classifier-only` (`route.requested`: its application's fixed route, else its override, else the
  project route, which the service publishes again to every shown chat when it changes). Its tone: quiet below 45%,
  warning from 8 points before the compaction point (84% when `off` or `unknown`), danger only when `off` and at least
  92% full; while Pi's last compaction notice is a start, with no `session-ended` after it, it spins. Hovering it shows
  its name. Its popover (`top-end`) shows the percent full, a bar of used then free space with a tick at the compaction
  point, used / window tokens in compact form, when Pi compacts automatically, and Compact now, which sends `compact`,
  shows a refusal inline, and is disabled while Pi compacts or a turn (Pi's or the classifier's) runs, since Pi's
  `compact` aborts the running turn.
- The input is a `contenteditable` textbox (`composer-editor.ts`, `composer-input.tsx`) in every `ChatComposer`. Each
  chip (`composer-chips.ts`, `contenteditable="false"`) stands for one pick: a page element (Select element or Ctrl
  held, through its popover, below), an application node or route ("Ask about this"), a source file or a
  catalog component. The draft's text holds U+FFFC where each chip stands and its picks pair with those marks by order
  (`composer-draft.ts`); each change writes both to the store, under `karst.chat.composer.v3`. A malformed stored pick
  drops with its mark; an unpaired draft keeps its leading pairs, drops surplus marks and gets a chip at the end per
  surplus pick, spaced apart; a typed or pasted U+FFFC makes none. A draft changed elsewhere (restore, move, a pick
  landing, a prefill) is shown with the caret kept by offset, never during an IME composition; a pick puts it after its
  chip.
  - The placeholder shows while the draft holds no typed text and no dictated words show: at the input's start when the
    draft is empty, after the last chip when it holds only chips and spaces.
  - Typing and line breaks go through `beforeinput`. In WebKit (a user agent with `AppleWebKit` and no `Chrome/`,
    `Chromium/`, `Edg/` or `Android`), an Enter within 100 ms after a composition ended sends, chooses and breaks
    nothing, since its committing Enter carries no composition mark there; elsewhere the marks suffice.
  - Backspace or Delete beside a chip, or its remove button, removes it whole, with the space after it where the text
    before it is empty or ends in whitespace. The input keeps its own undo stack (typing coalesced per word, a chip a
    step), paste inserts plain text and copy writes chips as their spellings.
  - Prompt recall (Helm's composer, `composer-recall.ts`): Up with the caret at the very start (an empty draft has it
    there) shows the chat's previous message, as typed without host blocks; each Up goes older, newest first, each text
    once. Down, with the caret at the start or end, goes newer and past the newest restores the draft the round began
    from, chips included, caret at its end. A recalled message is text only, caret at its start (so an ending `@Button`
    opens no picker, and the `/` picker opens only with the caret after the `/`): its spellings stay text and no
    references return. With a selection, a modifier, or the caret elsewhere the arrows move the caret; an open `@` or
    `/` picker keeps them; composition never reaches them. A step is one undo step. Editing or sending a recalled
    message ends the round; leaving the chat during one restores its draft. Tab storage keeps the person's own draft
    while any recalled message shows (an undo or redo may land on another), so a reload, a History version switch or a
    crash mid-round brings that draft back.
  - An element chip shows the Select element button's crosshair and a number badge: its place among the draft's element
    chips, the number its box on the page carries. Removing one renumbers both. Other chips have no number.
  - An element picked with Select element or Ctrl held opens a popover (`pick-popover.tsx`, `ChatPicksModel.chosen`),
    which every chat with a picks part has. Attach puts its chip at the caret the input last had. Comment turns the
    popover into a text field; Enter or Add puts the chip and the comment on a last line of the draft, and Shift+Enter
    breaks the line. Attach ends a selection the button started; after a comment it goes on until Esc, the button or the
    element limit. Releasing Ctrl ends selecting and leaves the popover. The `@` list's element row and a stale chip's
    "select again" attach directly and stop after one.
    - Edit stands after the others where the chat's controller has `editElement`: Helm's chats on a page with the Helm
      shell, not the standalone panel or an application's chat. It closes the popover, ends selecting, held too, and
      opens the element in Structure ([Edit on the page](projection.md#projection-inspector-and-palette)).
    - It stands below the element, or above it where the viewport ends or Helm is, over the application's dialogs. Its
      `pointerdown`, `focusin` and `focusout` stop at the window, so an application dialog or menu neither closes nor
      takes the focus back. It takes the focus only for a comment and returns it, with the selection, afterwards.
    - Esc closes it before it stops selecting. A press outside closes it and another pick replaces it, except while it
      holds a written comment: then both leave it, the pick saying so, and Esc counts only inside it. One popover is
      open per page. A popover that closes by anything but Add, Cancel or Esc (a pick in another chat, a direct pick,
      another conversation, unmounting) puts its written comment on the last line of its draft, the caret left alone
      (text only where the element has a chip or the draft holds 8); a draft that moves to another key (a blank chat's
      conversation is created) takes the open popover and the running picker along.
    - A comment on an element attached meanwhile is refused and kept. An Attach whose caret is at the last comment's
      end, or where its line starts, takes a line of its own; so it does where the line of a comment added right before
      it starts, when nothing else changed that draft and no other draft got a comment in between (BUGS #6502).
  - What the draft holds is not attached again. The element picker's hover label ends in "(attached)" over an attached
    element, whose popover offers Remove alone; a direct pick of it changes nothing, and neither click reaches the
    application. A shown pick is matched by its node; one with none (read back from storage, its popover closed) by
    release, source, tag, text and part (`sameElementPick`). A stale pick's element can be picked again. The `@` picker
    leaves out the files, components and routes the draft holds. A restored send or a moved draft keeps its chips, so
    its text stays whole; a restored send drops only a node the draft already holds.
  - A chip reads as its kind and name ("Page element Header", the kind `sr-only` text, as in a sent
    message's chip). Its hover card says what the agent receives with it and its pick's state on the
    page; its icon turns into its remove button on hover or focus, and a stale element chip's name
    is "select again"; neither button is a tab stop inside the textbox.
- Dictation (`dictation.ts`, `dictation-session.ts`, `dictation-controls.tsx`): every `ChatCardComposer`, compact or
  full, shows a mic between the context ring and Stop/Send where the page is a secure context with `SpeechRecognition`
  or `webkitSpeechRecognition` (none in Firefox). Before each dictation it asks
  `SpeechRecognition.available({ langs: [navigator.language], processLocally: true })`: `available` sets
  `processLocally`; `downloadable` uses the browser's default recognition and offers the pack (the switch and the
  explainer below), whose `install()` runs in the click; `downloading` says so and uses the default meanwhile, asking
  `available()` again every 5 s (at most 60 times) until the pack arrives; `unavailable`, a failed check, no answer
  within 1 s or no `available()` (Safari) uses the default. The mic's label is "Dictate", with "recognised on this
  device" added when it runs there; while the recognizer starts the mic shows a spinner, and pressing it cancels. A
  session is `continuous` with interim results; one that ends while the person has not finished or cancelled starts
  again, keeping all text heard (interim included). A session that heard nothing and ended with an error other than
  `no-speech`, or without an error within 1.5 s, failed; three failed sessions in a row stop the dictation, naming the
  last error. `no-speech` alone is silence: it neither counts nor resets the count, so a silent dictation runs to the
  limit. `no-speech` and `network` restart; `not-allowed`, `service-not-allowed`, `audio-capture`,
  `language-not-supported` and any other code stop at once, keeping the final words. `aborted` the dictation did not
  cause ends it, keeping its text. One dictation runs per page: starting one cancels any other that is not finishing.
  A failure, or the 2-minute limit's notice when the limit committed text, shows in the card's control row.
  - A full composer's Additional settings hold "Dictate on this device" (`DictationSettings`; on unless `localStorage`
    `karst.chat.dictation-on-device.v1` is `0`): on while preferred and the pack is there or downloading; turning it
    on installs a `downloadable` pack in the click, off uses default recognition; `unavailable` disables it.
  - The first mic press in a browser opens an explainer at the mic instead of starting: the 2-minute limit, Enter
    finishes and Esc cancels, where the audio goes, the pack's download when offered, and Start dictating. Start or the
    download marks it seen in `localStorage`; closing it otherwise leaves it unseen. Compact composers have no
    Additional settings, so the explainer is their only download path.
  - The mic melts into a recording pill: a 24-bar waveform from its own `getUserMedia` stream through an `AnalyserNode`
    (`voice-levels.ts`; flat when the stream cannot open), Cancel and Finish, and in the last 15 s the time left, which
    a status region announces. At 2 minutes it finishes. Every end of a dictation stops the stream's tracks and closes
    its AudioContext. A result that finalises words marks the newest bar; interim words mark none, nor does a dictation
    whose stream did not open.
  - While words show, a read-only copy of the draft replaces the input with the words after it, the words not final yet
    dimmed, then a caret; the input stays focused beneath it and still edits the draft. Finish (its button or Enter)
    appends the text to the end of the draft as one change (one undo step), chips and caret untouched; after a stop the
    recognizer has 3 s to deliver its last words. Text joins results, sessions and the draft with a space unless either
    side has whitespace there or both characters at the join are of a script written without spaces (Han, kana, Thai,
    Lao, Khmer, Myanmar, CJK punctuation). Cancel (its button or Escape), another conversation, the card unmounting or
    the composer becoming disabled or creating discards the dictation's text, unless Finish was pressed: then the text
    lands in the draft of the conversation the dictation started in, also after the card unmounts (the composer store is
    the page's). The host's keys run before the dictation's, so Escape or Enter on Helm's open `@` list goes to the
    list. Send is disabled while dictating; dictation never sends.
- Send writes each chip as `@` and its label's slug (an element's name, as below; a file's basename; a component's name; a route's path), unique in the message and
  absent from its typed text (`@Header-2`), and sends the chips as `references` with the page context and nodes they
  index ([Command set](#command-set)). A composer whose chat mounts no picks part (a compact chat) refuses a draft
  holding chips rather than drop them; more than 32 chips refuse. A refused send returns to the input while the draft
  holds no typed text, after chips picked meanwhile; Helm's composer shows its refusal or error in the control row,
  until its Dismiss or the shown draft's next change (text, chips or attachments; not the refused send's own return).
  In the integrated panel, while History shows an older revision, neither a send nor an answer in Helm's chat
  (question, preview, classifier, misfit form, row hold) nor a replay's Play or Autoplay (unpressed) goes: it asks
  History for the latest (`returnFirst`), which reloads the page, the draft stays, and composers (a playing replay's
  notice) say once "Back on the latest revision. Try again." (or "Add the attachments again."); one while a History
  view under 15 s old runs is refused. The application's own forms and the replay's automatic answers are not held.
- A picked element is named (`pickName`, `page-picks.ts`) by the component whose root it is: the outermost element of
  a package component's output (`Button`), or the single root a project component's use renders (`InfoCard`). Any
  other element takes a lowercase word from its role or tag (`heading`, `text`, `table cell`, else `element`), as does
  a part inside package output; a component that only holds or wraps it (`Router`) never names it. Server-rendered
  output that never hydrated always takes the word: the page holds no head for its uses. The hover label of both
  element pickers (Select element, Structure's Pick) is that name and the first 40 characters of the element's visible
  text: `heading "Your recipes"`. The source is on the chip's hover card.
- Attachments (`chat-attachments.ts`, `chat-attachment-views.tsx`): a composer given `attachments` (Helm's, on a new
  chat and a row with no owner, `ConversationControls.attach`) takes images and text files by paste, drop and an attach
  button that opens the file chooser. Paste takes the clipboard's files when it holds no text or only their names, and
  pastes text otherwise. An `image/*` file other than SVG is decoded and redrawn to a long edge of at most 1568 px, as
  PNG when a pixel is not opaque, else JPEG; SVG and every other file is read as UTF-8 text, a file over the budget only
  its first 8 KiB, to name it binary or too large. Each preparation runs while the add is counted on its draft
  (`startAdd`), which follows a move. A prepared item joins the draft where the add lands, fitted to the 4 slots and the
  128 KiB of file text; what does not fit, or does not read, is named in a status line above the input while the add's
  draft shows, kept per draft (an add that lands while another chat shows is named when its chat shows again) until that
  draft's next add or successful send. Thumbnails and file chips, each with a remove button, show above the input.
  `send` refuses while an add runs, over 4 items or over the budget, and in a composer without `attachments` while the
  draft holds any ("Remove the attachments: this chat takes none."); Enter reaches the same check, and send checks again
  after `prepare`. Send carries them as `images` and `files`, the pending record keeps them, and a refused send returns
  them with its text. A restore that would pass 4 items or the budget is refused ("Remove attachments to restore this
  message.") and the failed row stays. Attachments live in the page store only: tab storage holds none of them, so a
  reload drops them. A move joins both drafts' attachments; send's check refuses a joined list over the limits.
- A full transcript reads a user message's image blocks through `ConversationsChannel.attachment`
  (`GET .../images/<timestamp>/<index>`, the content index; `attachment-images.ts`) once the message is no longer open,
  one request at a time, into a blob URL; a 404 is asked once more after 1 s, and a failed read keeps the
  `[image <mime>]` placeholder. A queued read whose rows all unmounted, or whose transcript was disposed, is skipped,
  and a request is aborted after 30 s. A compact transcript and a tool result's images keep the placeholder. A user
  bubble shows the files its attachments block lists as chips (name, size).
- A Stop, also of Pi's retry wait, reads "Stopped"; `length` or Pi exiting mid-message keeps its reason and text. An
  `error` reads one sentence by kind from Pi's text, kept under Details (`provider-error.ts`; a 403 is no login problem,
  pi-ai's account limits read "returned an error"). `willRetry` and `auto_retry_start` mark the failed message; the next
  reply before a user message is its retry. A chain shows one line (`stopNotes`) in chat and activity panel: neutral
  while Pi retries, muted once one worked, else as its last attempt ended, an error red ("Gave up after 4 attempts.")
  under the card title "Failed".
- When the last turn ended `error` or `aborted` and nothing runs or waits, its card's footer offers Retry
  (`retryableReply`, `chat-retry.ts`, `ActivityCardActions`): the transcript's card, the dock's card beside Reply and its
  column; a failed card whose title is its only step keeps a footer for it. After a Stop (also of a retry wait or while
  a tool ran) it is Continue, the same command; Pi exiting mid-message (no reply on Pi's branch), `length`, or a turn
  with no assistant message (a service restart can leave one) offers neither. A press sets a model the
  draft holds as Send would, then sends `retry`. The service refuses it
  `transition-busy` while a turn, a queued send or a configuration change runs, and `context-stale` when the last turn
  offers no Retry or Pi refuses; else it runs as a prompt's turn (policy refresh, program claim, writer hold, a prompt
  offer; draft-only again when the failed turn ran draft-only) and sends Pi `karst_retry` with `by: "person"`, answered
  once the re-run started. Pi finds the failed or stopped reply on the branch, drops it from model context and runs a
  hidden `karst-retry` record, so the re-run carries the request again with no new user message and joins the same
  turn and card; after a Stop while a tool ran, the finished steps and the tool's aborted result stay in context. The
  failed line reads "Retrying…", then "<sentence> Retried.", a stopped one "Stopped. Continuing…", then "Stopped.
  Continued.", muted, whatever the re-run did; the re-run counts its own attempts and sets the turn's icon and title.
  With no reply after the record, the failure or Stop stands and the button is offered again. Retry hides once answered until the conversation shows the
  record; a refusal shows under the card's buttons, coded, until the next Retry or a chat change.
- The panel's and the side panel's resize handles (`resize-handle.ts`) start a drag on the primary button only, follow
  that one pointer, and end on release, cancel, lost capture or window blur; pointer capture keeps a drag over an
  iframe. Keys: arrows step 16 px, 40 px with Shift, Home and End go to the limits; a key stores the width it set. The
  shell's pinned handle is the catalog's `ResizableHandle`. Its edges match the dock's. Studio opens and closes with a
  slide at its full width (`helm-chrome.tsx`, `motion.ts`, the dock's resize timing): pinned, its pane's width follows
  it; as an overlay it slides over the page. Its state (`data-state`, the tab's `karst.helm.open`, closed while unset)
  changes at the start; when a closing slide ends the launcher shows and the aside loses its fill and clip. Sliding out
  it is `inert`, so a button passing under the cursor starts no tooltip. A toggle mid-slide reverses it; under reduced
  motion it is instant. The side panel's handle also snaps to the strip, which it stays beside: a drag more than 30 px
  under the 360 px minimum collapses the panel, and a drag back to within 20 px of the minimum opens it there. Home, or
  the shrinking arrow at the minimum, collapses; from the strip the growing arrow opens at the minimum, End at the
  maximum, and the shrinking arrow one step under the kept width when that is above the minimum. Standalone content
  (the dock's Steps) has no strip: its header has no Collapse, the model ignores a collapse, and its handle stops at the
  minimum.
  It starts at 720 px, the graph at the widest (all but 320 px of the application's width, never under 560 px); the
  graph's width and the other content's are stored apart, per tab.
- A terminal agent never blocks Helm chat: terminal and service conversations hold separate grants.
- An editor request is offered for explicit insertion; it never replaces an unsent draft. Restored text (a rewound or forked message's, its id prefixed `RESTORED_TEXT_ID_PREFIX`) fills a draft empty when it arrives and is dismissed with no offer (`insertsRestoredText`); over an unsent draft it is offered as "Restored message:", an extension's text as "Extension requested editor text:". A refused dismissal of inserted restored text offers it again, and its Insert only dismisses.
- Blocking dialogs render as dialogs; no Karst consent depends on them. They show above the transcript as cards
  (`extension-dialogs.tsx`): a "Waiting for you" badge, Cancel and the main button last; while an answer is on its way
  the card reads "Sending…", the pressed button shows its spinner and keeps the focus (Escape on Confirm or on an option
  moves it to Cancel) and the other buttons wait, and a refused answer shows its reason in the card. A confirm message
  taller than the card's limit is cut off with a fade and opens in place. An answered dialog leaves at once; focus in it
  moves to the next dialog, or else to the composer.
- A reply that searched the web shows a Sources row (`web-sources.tsx`): "Sources", then each host without `www.`
  once, as a link to its first source opening in a new tab, its title on hover. The records are the `karst-web-search` entries on the
  tree's current path ([Authoring surface](authoring-surface.md#bash), provider web search), matched by the reply's
  `timestamp` (`webSourcesReply`; only normalized `http:` and `https:` URLs). The full transcript shows a row per
  searched reply of a turn under its final answer, a compact one under the reply, after the settle's tree refresh.
- The full transcript groups each turn (`turnActivity`, `activity-model.ts`): its first bubble, the
  entries before its first step (`cardIndex`) other than thinking, a summary card, its entries from there to the final
  answer, the final answer, then the entries after it (`answerIndex`), such as a stop note. `turnActivity` takes its previous result and returns the
  same object for a turn whose messages are the same objects and whose `live`, `compacting`, the open questions
  and the open classifier record are unchanged and whose turn before was kept too, so a streamed delta updates only its own turn. A live turn whose only change is its open reply's parts (text, thinking or unfinished calls), or a new empty reply after one that ended for its calls, may continue from the previous turn, reading only the changed parts and equal to a full build, so a delta's work does not grow with the turn; a change it does not continue (a reply's end, a plan call, a finished result, and others) builds the turn again. Within a re-created turn it returns the previous row (matched by tool call id, nested rows included) or entry (matched by `key`) object for one whose own fields are all the same values (`===`, arrays item by item, the row's view and nested rows compared the same way), so only the rows that changed re-render; a list (`ActivityList`) reads its host's `folded`, `rail` and `live` through memos, so a new turn object re-runs no row whose entry it kept. A call whose input matches the last call's for the same messages array (open questions, classifier waiting and turn, `running`, `compacting` and endings by identity) returns that call's turns: Helm's transcript and its dock build from one state, and the second takes the first's. The card (`activity-list.tsx`), filled with `card` (lighter than the background in light mode, a step brighter in dark, short of the composer's `muted`), shows a state icon (a finished turn with no open row or stop note shows instead the icon of the step its title names first, `ActivityTurn.lead`: that tool's family (`app_observe` an eye, `app_act` a pointer), or a thought's lightbulb; the check for a tool of no family), the title (`turnCardText`; with a plan, the plan's heading over the step summary and its tasks, below), the elapsed time while the turn
  is live, counted from the turn's first message `timestamp` so a reload keeps it (a classifier
  turn's from its record's `startedAt`), then, once the turn has finished, its duration in the same
  place, "42s", its hover and screen reader text worded by the icon: "Worked for 42s" (done), "Stopped
  after 12s" (stopped) or "Failed after 8s" (warning) (`finishedTurnTime`). A finished turn without a
  card (a plain answer, a classifier turn) shows those words once, in a muted line under its last reply
  (`turnTimeLine`); a turn with a card shows the time only in the card. The duration runs from `ActivityTurn.startedAt` to
  `ActivityTurn.endedAt`. A classifier turn's runs from its record's `startedAt` to the record
  message's `timestamp`. Pi stamps an assistant message when it starts streaming and keeps no end
  time, so Karst's Pi extension records ends itself, once per run: its `message_end` handler notes,
  in memory, each assistant message that did not stop `toolUse` (its `timestamp` and the time it
  ended); `agent_start` notes the run's start once; its `agent_settled` handler sends one custom
  message `karst-turn-end` with no content, `display: false` and `triggerTurn: false`, whose details
  are `{ v: 2, runStartedAt, ends: [{ reply, endedAt }] }` (`HelmTurnEndDetailsV2`, the latest
  `HELM_TURN_END_REPLIES_MAX` = 256 ends), after a stopped or failed run too. In Pi's print mode
  (`karst agent` with stdin not a TTY) it sends none, so that run's turns have no duration: print
  mode writes the transcript's last message only when it is the reply. Pi holds a prompt that
  arrives while it emits `agent_settled` until its handlers returned, so the record lands before the
  next run. Nothing is appended mid-run: Pi's `continue()` takes a follow-up queued after the loop's
  last poll (by an `agent_end` handler, or during threshold compaction) only while the transcript
  ends with the reply, and Pi would treat a custom message as a turn start when it picks a
  compaction cut point. An agent turn ends at the `endedAt` paired with its last assistant message,
  which must not stop `toolUse`. It starts at its first message's `timestamp`, or at the end of the
  turn before it when that turn's end is in the same record: Pi stamps a queued follow-up or steer
  when it was queued, not when taken. A turn has no duration when its first message starts no turn
  (a compaction summary is first after a reload of a compacted turn, stamped at the compaction), or
  when it started more than `RUN_START_SLACK_MS` (2 s) before its record's `runStartedAt`, which
  means Pi exited inside it and a later run finished it; the slack covers the time between Pi
  stamping the prompt and `agent_start` (`before_agent_start` handlers, image preparation). A
  continuation that waited on pre-prompt compaction exceeds it and shows no duration. The extension
  drops the record from model context in its `context_with_system` handler, where it is still a
  `custom` message (Pi turns it into a `user` message only after that hook), so the leading system
  message, the tool list and the cached prefix stay as without it; a `context` handler that changes
  a message would refold Pi's system messages. In the transcript the record belongs to no turn and
  starts none; nothing renders it, and no other reader of the turn (its entries, title, icon, the
  next-step, continuation and Retry readers, the compact rows) sees it. A turn waiting on a
  question has no duration, nor has an agent turn whose last reply no record names (Pi exited
  before the run settled, however late the next message came), or whose end is earlier than its start.
  Deploy's turn controls ([Browser runtime: Deploy](browser-runtime.md#deploy)), "Open tool" for each program the finished turn saved, not an ephemeral one (a question's form, `programSaveOf`), when the view has program links, and "Steps" (described by the title and, under a plan, the step summary; absent for a finished turn with no entries, or whose only step is a thought of headings alone (`stepsInTitle`); a finished turn with no rows whose only step is a thought with headings is titled by them); its icon is an open sidebar for the side panel, a caret where it expands in the chat, none for the dialog). A turn with neither a title nor a plan has no card. A turn's first step (a tool call, a plan update or a stop note) gives it its card, so a live turn has none before one and a plain answer never has one; the card sits at that step (`cardIndex`, 0 for a carried plan or a thought's headings), and text before it shows above it, never folded, as the answer shows, so a card arriving moves no text already read; thinking before it streams there while the turn has no card, and moves to the start of the card's steps once it has one, so only what the agent wrote to the person stays above the card. "Steps" opens the activity panel where
  there is one with room (below); otherwise it expands the turn in the chat, on a rail with a marker
  per tool family (a question's: a bubble with a question mark), its line starting at the card, and the entries after the answer stay off the rail. Collapsed,
  only entries that never fold show: open rows, continuing bubbles, classifier records, other
  messages, stop notes and unknown parts. A refusal a later save of its turn proves reads "Refused, later saved" and is not open; while the turn runs, one a later save could still prove reads "Refused, still working" (`markResolutions`). A drafted result with diagnostics and a refused `accept_draft` or `application_write` resolve when the nearest later save or discard on the result's target is a save; a refused `apply_patch`, `source_edit` or `bash` edit with paths once each path is saved later on that target; a request `application_write`, `apply_patch`, `source_edit` or `accept_draft` refused before it reached a target ("Refused: <code>", as KST_SOURCE_REQUEST_INVALID from Pi's argument check, or the tool's own refusal) when the nearest later save or discard whose call has an equal `target` argument, as written (absent equals absent), is a save, whatever tool made it.
  A finished turn's step summary (`summaryTitle`) names its open rows and stop notes, its saves, the last step that changed the running app, its data or its packages (`app_act`, `data_create`, `data_update`, `data_remove`, `cleanup_database`, `dependency_add`, `dependency_remove`, `dependency_update`) or, when nothing before it names the turn, its last step, then counts the files read and the other steps: "Used the app on /: Create a plant entry, 2 other steps". A `dependency_*` row names the package its call gave ("packages" for an update of every one): "Adding zod…" while it runs, then by the result's outcome "Added zod 3.23.8", "Updated zod to 3.23.8", "Removed zod" (the version from `changed`; an update of every package names the direct packages that moved, "Updated left-pad, ms and 1 more"; ", 1 warning" when the accepted change warned; an add's range and `dev` as its chip), "No change: zod already added", "Asked to confirm 2 new packages" (open, with Review, which shows Settings and opens the Packages dialog for that change; once `ended` lists the change, the row reads as its ending, "Added zod 3.23.8, you confirmed", and is not open; a change in neither `ended` nor `waiting` reads "…, no longer waiting" and is not open; Helm reads status for this only while such a row is mounted and its ending unknown; a Review of a change no longer held says so in the Packages section), "You declined adding zod", "Replaced by a newer change", or "Could not add zod: <codes>" (refused, also before it ran; "Adding zod held: <codes>" when held), which folds as a failure.
  A saved `application_write`, `source_edit`, `apply_patch` or `accept_draft` whose call gave a revision title (`metadata.title`) reads as that title, as written (`revisionWords`), and the step summary names a turn's saves by the title of the one with the largest arguments and counts the others ("Build the chess board, 1 other save"), or, when that save gave none, by what they saved ("Saved 3 files"); the line under a saved row is the call's `metadata.description`, or else, under a title, the words the save would read as without one (`descriptionOf`). Running with complete arguments, such a writer reads as its save will, in the present: its title, else an `application_write`'s operations ("Creating recipe CRUD…") or its action ("Editing 2 files…"), with the line under it the same way (`runningWrite`); while its arguments stream, the title, the description, the `source_edit` and `apply_patch` file paths and the `application_write` operations closed so far stand in (`streamedArgs`, carried from delta to delta in O(delta) work, so the row names the change before its sources arrive); otherwise a saved `application_write` with no `paths` names its operations, without those its entries report `unchanged` ("Created recipe CRUD, updated app settings"); more than two different ones, or one without a short name, read "Changed the application" (`writeChanges`); a draft without diagnostics reads "Drafted: create recipe CRUD, not saved". A save's row does not say where pages showed it: `rendered` adds words only for a failure or a save not served. A `recover_write` reads as the save it recovered, and an `attachment_save` names the `path` it saved ("Saving logo.png", "Saved logo.png"). One that failed ("the page failed: <component>", "the server failed: <entry>") or was not served (reason `not-served`: "not served: <code>", the hold's message as detail once its turn settles unresolved, else its paths) is open until a later served save of its turn and target resolves it. A save is served when its result carries `rendered` and its reason is neither `not-served` nor `superseded`, so a save without the field resolves neither; a failure needs one on which a page reported no failure (`shown`, `partly-shown`, or `not-observed` with reason `not-shown`, `still-loading`, `tracking-off` or `no-component`; not `no-page`, `timeout` or `superseded`). The row then reads "Not served, later served" or "Failed on the page (or server), later repaired", and "..., still working" while the turn runs. The entries render in three lists split at `cardIndex` and `answerIndex`,
  each keyed by tool call id or part key, and every entry of a mounted turn stays mounted, so a row
  is never remounted as its turn settles or folds. Focus inside an entry that folds away moves to
  "Steps". An empty conversation shows the host's empty state (`empty`).
- Helm's log, `<Chat>` and `<CompactChat>` mount only the turns (compact: the messages) in and near the view
  (`@karst/chat/transcript-window`, on `@tanstack/virtual-core`): the list's padding and each row's top margin stand for
  the rows not mounted, from each row's measured height or, until it mounted once, an estimate from its text. The live
  turn, a turn whose row holds input (an open question or classifier question, a preview's answer form, a misfit or
  rename confirmation not yet resolved), the turn holding the focus, every turn a selection spans and, while search is
  open, the turn of its hit stay mounted wherever the view is; other open rows follow the window. A turn's "Steps"
  expansion, search's unfold and its reasoning times outlive its row; row disclosures (thinking) open folded when the
  row mounts again. The activity panel shows its turn by key while the row is not mounted and is released only when the
  turn leaves the conversation. Each row carries `aria-setsize` and `aria-posinset`. A `ChatTranscript` an author places
  in their own scroller has no window and mounts every row. A scroller with no height mounts every row.
- A streaming text part and a final answer show their text in word steps (`createPacedText`, `paced-text.ts`): every 42
  ms the shown text advances to a word boundary, about 390 ms behind the text received and at least 125 characters a
  second, so Markdown renders at most 24 times a second however fast deltas arrive. A part shows what it holds when it
  mounts. Once the part is final the whole text shows within 432 ms, and only then is Markdown's `final` set; text that
  does not continue the shown text, reduced motion and a hidden document show the received text at once. Copy, search
  and the status region read the part, never the shown prefix.
- A `karst-continuation` custom message records an automatic continuation. The reducer keeps its `details`
  (`HelmContinuationDetailsV1`: `kind` `plan`, `next-step`, `home-page`, `unfinished` or `stopped-call`, `triggerTurn:
  true`, `count` from 1 to `limit`, `limit` at most 3), as it does for `karst-classifier` and `karst-turn-end` and for
  no other custom type. The transcript words the row from `details` alone (`continuationRow`: "Automatic continuation, N
  of M." and the kind's line in `CONTINUATION_REASONS`), never as the person's bubble. It starts its own turn, so its
  rows, proofs and elapsed time are its own and its save does not resolve the person's turn's earlier refusals; details
  that fail `ownHelmContinuationDetailsV1` render as a plain custom message and start no turn.
- The activity panel shows one turn in the side panel, which renders beside Helm in the shell's `[data-helm-side]`,
  above the dock (it is in Studio's pane, which stacks above the dock; with Helm's popovers above a raised dock too, `gen-ui-style.mts`), and holds one owner's
  content: opening it or the Structure tab's graph replaces the other. Helm's chat panel provides `ActivityPanelContext`
  (`@karst/chat/transcript`) around its transcript, one owner per chat panel body (`activity-panel.ts`), and the dock
  card's log and pane share a standalone one: its side panel content shows without Studio, from the viewport's left edge,
  opening at Studio's default width (520 px); its handle resizes it as beside Studio, between 360 px and the viewport
  less the dock's least part (360 px), the width stored apart (`karst.helm.side-standalone-width`,
  `standaloneSidePanelWidth`), and it needs only 560 px of viewport. Opening it closes an open
  Studio at once, without the slide; opening Studio closes it; the Chat tab's visibility does not. While it shows, the
  side panel's host carries its width as `data-standalone-edge`, where the dock's part starts, and the chrome's launcher
  stays above its bottom-left corner. An application `<Chat>` provides a modal dialog instead (`activity-dialog.tsx`).
  Without either, or while the side panel lacks room (`available()`), "Steps" expands in the chat, and compact
  transcripts have none. The panel, titled "Steps", shows the user message that started the turn, off the rail, then the
  turn's entries on the rail, live while the turn runs, a message that steered the turn among them as a bubble and the
  final answer as a text step at its place (`panelEntries`), though the chat shows it too; the rail's line starts at a
  planned turn's card, else at the first step's marker; an empty finished turn reads "No steps recorded for this response." Under the panel's first message, above its card,
  and under the card of a turn expanded in the chat, each user message shows the `<karst-context>` entries it carried, folded
  (`hostContexts`), as "Attached context" (or "Selected nodes"), and not its `<karst-page-context>` lines. A user bubble
  shows only the typed text, its chips, its images and its attached files. The panel's rows take `consent` false and its
  classifier records show no form, so questions and confirmations are answered only in the chat; its user messages have
  no Rewind or Fork. The content runs under the side panel's owner, so its opener hands it (`useTurnPanelContent`) the
  program links, the image reader and Helm's highlighter (`panelHighlighter`, which code outside `[data-helm]`, such
  as the dock's and the side panel's, finds through the document's `[data-helm]`). A panel's turn is named by its key;
  a classifier turn keeps `classifier:<turnId>` once its record lands, so the panel stays open on it. While it shows,
  open or as a strip, the turn's card is selected (`aria-current`, a ring). "Steps" on that turn does nothing while
  the panel is open and restores the strip, moving the focus to Close; on another turn it replaces the content
  (`activityPanelAction`). The side panel's header Close closes whatever it shows. That header is behind the content,
  as Studio's strips are (`studioStripPaths`): the content's shadow falls up onto it and its top
  edge ends in the same curve. The activity panel closes on it, on Escape unless something took the key (`keyTaken`, shared with a held page handle: its default was prevented, not counting an app's open dialog keeping it from its own layer, `Symbol.for("karst.host-input-kept.v1")`, which marks it only when no Helm control took it first)
  or a `[data-helm-overlay]` is open, when the conversation id or `contextToken` changes or the Chat tab stops showing
  (`activityPanelStays`), when its turn leaves the transcript, and, opened from the dock, when the dock collapses or
  minimizes. Opening moves the focus to Close; when the content leaves while the side panel holds the focus, it returns
  to the turn's "Steps", or to the composer's input when that turn is gone.
- Helm's log and the activity panel stay at the bottom while the reader is within 80 px of it
  (`@karst/chat/follow-bottom`, shared with Logs, the history panel's notices and application chats). A `ResizeObserver`
  on the scroller and on its content, the log's `[data-helm-log-content]` or the panel's `[data-activity-panel]` inside
  the side panel's scroller `[data-helm-side-scroll]`, keeps the bottom in view as content grows or the scroller
  shrinks; the follower's own scroll event, which arrives a frame later, never counts as the reader leaving. A click
  inside a `button[aria-expanded]` or a `summary` stops following until the reader scrolls back down, so a row they open
  stays put. A send the service accepts follows the log again. When work starts (a run or a classifier turn for the log,
  the shown turn going live for the panel), a reader who stopped following follows again if they were within 80 px of
  the bottom before the new work grew it. The log starts at the bottom each time Helm shows it, and its window starts at
  the last turns. While it follows, only the follower moves the scroll position; otherwise the first row in view is
  anchored on its first element in view, read on each scroll and when following stops: growth above that element (a row
  wholly above the view, content inserted at the cut row's start, an image loading above the fold) moves the scroll
  position by as much, so what is in view stays put, and growth below it (a turn expanding, an answer streaming) moves
  nothing (the log sets `overflow-anchor: none`, so the browser does not move rows again, and the log does not follow
  again for those moves). The panel starts at the bottom of a running turn and at the top of a finished one, whatever
  the side panel showed before. Both scrollers reserve their scrollbar's gutter (the side
  panel's not for `fill` content, the graph and the file viewer) and always show the theme's
  scrollbar ([Styling](styling.md)): a 6 px buttonless thumb where `::-webkit-scrollbar` exists.
- Studio's composer and the open dock card's float over their log's bottom edge
  (`floating-composer.ts`): the log fills its box, its end padding is the composer row's height,
  so the latest turn and the scroll-to-latest pill sit above the composer, and the row's right
  padding is the log's scrollbar gutter, so the composer spans the messages' width. Both are
  measured by a `ResizeObserver` and written in the next animation frame, so neither write resizes
  an observed element inside the resize pass that reported it. What floats is opaque: the composer card, its record rows and the pointer to Connect.
- Helm's log and `<Chat>`'s fade their edges while content is behind them (`@karst/chat/scroll-fades`); the dock card's
  log also fades behind its floating composer, and the latest turn, above the composer's band, shows whole at the end.
  While the reader does not follow and content is below the view, a scroll-to-latest pill
  (`@karst/chat/scroll-to-latest`, `aria-live="off"`) sits over the log's bottom centre, outside its mask: a round arrow
  ("Scroll to latest"), or, once turns arrived since following stopped (one per prompt), "N new turns" with a dismiss
  that drops the count and keeps the view; focus on the dismiss moves to the arrow. The arrow scrolls smoothly to the
  end, at once under reduced motion, and the log follows again; focus on the arrow moves to the log (`tabindex="-1"`).
  Neither moves focus that went elsewhere.
- Ctrl+F or Cmd+F with the focus inside Helm's panel opens a search bar over the log's top right corner
  (`@karst/chat/search-bar`, `role="search"`); elsewhere the browser finds as usual. Matching runs on the conversation,
  not the page, so a turn the window has not mounted is found: over the text a turn shows unfolded (its prompt and
  steers, text entries, final answer and row sentences), never tool inputs or results, case-insensitive, a space
  matching any whitespace. The bar shows "n/total" (read politely); Enter or its down arrow button goes to the next hit,
  Shift+Enter or its up arrow button to the previous, both wrapping. Going to a hit stops following, mounts its turn,
  unfolds it when the hit is in what its card folds, centres the hit and marks every hit mounted, the current one apart
  (CSS Custom Highlight API). Where the conversation and the page count a turn's hits differently (Markdown marks, a
  folded block), the page's hit nearest the counted one is current. A turn search unfolded folds again once search
  leaves its hit: another turn's hit, a new query, a move with no hit left, or closing (Escape, the cross); closing
  clears the marks and returns the focus to where it was, or, when that control left the page, to its turn's "View
  activity" (the turn mounted again) or else the composer.
- A turn's plan (`ActivityTurn.plan`, `plan.ts`) is the list its last `update_plan` call with a decoded result set
  (`ownPlanDetailsV1`, exact). Plan calls leave `rows` and `entries`, so they count in no title and end no final answer;
  a pending or running one shows once its result lands, and one that failed or whose result fails the decode stays an
  ordinary row. A task in progress is `active` while the turn runs and `pending` once it ended, never running; unticked
  tasks stay unticked. A turn that set no plan shows the open tasks of the plan the previous Pi turn set itself
  (`carried`, one turn, a task in progress shown pending; a classifier turn is passed over). The plan never sets the
  card's icon or the step summary (`ActivityTurn.title`), so a ticked task cannot hide a refused save. Hydrated messages
  and live events give the same plan.
- A turn with a plan has one card (`turnCardText`, `planHeading`): its title is the active task (its active text) while
  one runs, "Carried over" for carried tasks, else the plan's `title`, followed by the turn's time (`CardMeta`), with no
  done count, since the tasks show; the step summary sits under it, and the tasks (`TaskList`, `task-list.tsx`) under
  that, inside the card and outside the fold, so a collapsed turn still shows progress; the tasks always show, with no
  toggle. One list per turn: a new plan call updates it in place, its tasks keyed by id. Each task's mark is labelled
  "Not started", "In progress" or "Done". Motion stops with reduced motion and while the document is hidden. The
  activity panel shows the same card above a planned turn's entries at the full width (`wide`), without "Open tool" or
  "Steps". A compact transcript has no card: each `update_plan` call stays its tool line.
- A live turn's live step (`ActivityTurn.liveStep`) is the running row's sentence; else "Compacting…" while Pi
  compacts the context (`compactionRunning`, a Pi turn only); else "Retrying…" while its last reply's line says a
  retry waits (`stopNotes`), until the attempt's reply opens; else what the model does: "Writing…" while reply text
  streams words, "Starting…" while a Pi turn has nothing but bubbles and Pi opened no reply (it opens one once the
  model service accepted the request), else "Thinking…", which covers a thinking block, a wait for the next words and
  a classifier's turn. Its icon (`liveLead`, `liveGlyph`) is the live card's, the live line's marker and the dock
  line's: the tool's family icon, a lightbulb (Thinking), a speech bubble (Writing), round arrows (Retrying), meeting
  arrows (Compacting), a turning arc (Starting; still under reduced motion); an open question's icon stays. Once the
  turn has a row or a plan it is the step summary, until a row is final. Before its first step the live line alone
  shows it, off the rail and without a marker, where the reply will show. The list before the answer ends in one live
  line (`LiveRow`, `data-live-row`) that stays mounted and opens or folds by `data-open`, so rows never move; it is
  hidden with a folded list and `aria-hidden` while closed. It holds open until the turn has more than bubbles, and
  otherwise opens only after nothing visibly moved (a running row, text or thinking streaming words, or redacted
  thinking streaming) for 300 ms; an open line hands over without folding. The line and a live card title and step
  summary carry `aria-live="off"`, so Helm's log does not announce them. A windowed list carries `aria-live="off"`
  too, so rows mounting as the reader scrolls are not read as new. One `sr-only` `role="status"` region beside the
  log, outside its `aria-live`, reads the live step while a live turn has nothing else (`liveStatusText`), and, once a
  turn ends, its final answer as plain text (`spokenText`: no Markdown marks, fences or table rules) until the next
  turn starts; a windowed compact list reads each assistant message that ends the same way. Helm places it from
  `ChatTranscript`'s `onLiveStatus`, a chat with its own log beside that log. Helm's link status shows only
  Connecting, Reconnecting, Disconnected and Starting (`linkStatusText`), as a dot and a word in the footer's status
  slot (the standalone panel's header without the shell), so it never moves the panel. A busy line shows at least 300
  ms before another busy line replaces it (`createLinkLinePacer`, the browser launcher's pacing); an empty status or
  Disconnected shows at once. While the link is busy the dot pulses and the word is the catalog's `ShimmerText`, its
  trailing dots animated; it is not a hover target, and a retry's "The connection to the service failed" with the raw
  cause (`linkFailureText`) is `sr-only`. A running turn shows in its card. A command failure shows once as an error
  toast when it appears or changes. A sent message shows as a muted bubble until the log holds it.
- Thinking in the list is a reasoning block (`ReasoningBlock`, `data-reasoning-state`), live while its turn runs and its
  part is not final. Leading headings (lines of only bold text) are its label, joined with commas, and the text below
  them its content (`thoughtOf`); with no such text (only headings, empty or redacted) it has nothing to open and no
  hover effect. Live, it opens itself once it has text and shows the newest in a masked viewport; with reduced motion, a
  still block that scrolls. Ended, it folds to its headings and, muted, "· 3s", or without headings to "Thought for N
  seconds", timed on the client from when the page first saw it live. The timing is kept per part key in a map the turn
  owns (`ReasoningTimesContext`) and passes to the side panel's copy, so a block mounted later shows the same duration.
  A part first seen final reads its headings alone or "Thought", and a redacted one "Thinking (redacted)". Its content
  mounts on first open, stays mounted after, and is `inert` while closed. Compact transcripts keep the thinking disclosure.
- A tool row is one line: the sentence (code files read, changed or being changed are counted, a saved attachment
  named), the call's subject (`ToolRowView.subject`: guidance topic and section, diagnostic code, catalog query or
  template, `load_tools` groups), a path chip when the sentence neither names nor counts them, and a caret, with
  `data-tool-state` and `data-expanded` (`"false"` with nothing to expand). An open row starts expanded and expands on
  opening; a running row can open. A writer whose arguments stream, once they name a file or close an operation (`ActivityRow.stream`), opens by itself and folds when they land, a person's toggle in between holding, and hides its paths line meanwhile; opened, it shows them (`WriterStream`, redrawn at most once per animation frame): each closed file as one line (`src/a.tsx · 212 lines`, `· −3 +5`, `· deleted`), the open one's header (an `apply_patch` file by its verb, `Update src/a.tsx → src/b.tsx`, `Add`, `Delete`; Begin and End hidden) over a viewport about 8 lines tall that follows the newest line (a fixed line height; only the last 16 lines and the typed one in the DOM), and an `application_write`'s closed operations as sentences, consecutive equal ones merged (`Editing elements ×3`). A `write`'s and an `Add File`'s lines are coloured as each completes, from the grammar state the lines before it left (`colourLog`, once per line whichever view shows it), within one 4 ms budget per frame shared by every view, the typed line plain; `replace` and patch lines take +/− tints only. Colour comes only from the panel's highlighter (`lineColourer`, `pathLanguage`), so an application's chat streams plain lines. Expanded, the line wraps and the row shows the paths its body does not title, its
  body (`ToolBody`, `tool-card.tsx`), nested calls, and "Technical details": a dialog with Input and Result tabs as JSON
  `CodeBlock`s cut at 20,000 characters; it fits the shown tab, at least 672 px wide and at most 1152 px wide and 44 px
  under the window's height (less where the window has less room), where a long line wraps and the block scrolls down,
  and while open keeps the largest size it reached (`keepLargest`), so the other tab can grow it and never shrinks it.
  Result is the MCP object, a Pi tool's non-empty `details` or the JSON its text holds (Pi records a thrown error with
  empty `details`, so its text shows); an undecoded result (`ToolRowView.decoded`) also shows inline. A write the Pi
  bridge answered unsent under a stop (`details.notSent`
  `mutation-stopped`, [Pi bridge](authoring-surface.md#bash)) reads "Not sent: writes stopped after a system fault" and
  folds in the failure tone; any other tool error whose result does not decode (a thrown error's text) reads "<tool>
  error" and folds in it too. A body says only what the sentence does not, code as `CodeBlock`s and paths as chips:
  guidance markdown or "Could not read guidance: <codes>"; a diagnostic explanation's facts; source ranges by path and
  span, several files as closed rows, a long diagnostic closed unless the read was refused, listed paths with size,
  search matches, and a note off a clean project draft ("Saved source"); a save's unknown outcome, stale or dirty draft
  and confirmation reasons, then `modules` diffs or "Saved diff unavailable" over the requested change; `bash` script
  and output; a dry run's changes; loaded tools; diagnostics with code, location and repair, a notice
  (`NOTICE_DIAGNOSTIC_CODES`, the registry's `notice` rows) out of the error colour; hashes, bases and statuses stay in
  Technical details. A waiting `data_update` or `data_remove` row shows its body alone (Technical details if undecoded);
  `ToolLine` is one line.
- An `app_observe` or `app_act` row reads "Using the app: <intent>" while it runs (the call's `intent` argument on one line, its whitespace runs collapsed, cut at 100 characters; "Using the app…" without one, and "Stopped using the app: <intent>" once stopped). Done, it shows the intent (without one "Observed route", `app_act`: "Used the app on"), then the route the tab ended on as a chip of its own (`ToolRowView.badge`: the Projection tab's route dot, a route past 80 characters cut and whole in the chip's title), then "page replaced" for `document-replaced` or "interrupted by user input" for `interrupted-by-user`; where the tab started is not shown. The chip links to the route when it is a path of the page's origin: a plain click asks the app's Router (`APPLICATION_NAVIGATE_EVENT`), and without one the browser follows the link; the row's trigger covers the row and does not contain the link. The row's accessible name reads "<intent> on <route>"; a turn's step summary (the card's title, the dock's line) names such a step by its intent alone; a KST_APP_OBSERVATION_UNAVAILABLE refusal reads "Could not use the app: " and its reason in words ("turned off for this chat", "no tab with the app", "stopped on the tab", …) in the failure tone. A KST_SOURCE_REQUEST_INVALID refusal shows its code in the failure tone and folds. An ended `app_act` row's body lists each reported step: its verb, its target's name (else the name, key, route or handle the call named) and its outcome in words ("done", "done, not settled (calls)", "no target by that name", "several targets by that name", "not run, the call named an older observation" for a list refused whole, a covered target's covering element, …), with ", no change seen" after a step that reads `reactionSeen: false` and "; later steps did not run" after one the list ended at before a name step, then the step `stepRunning` names, worded by the ending or refusal reason ("the page reloaded during it", "the tab lost the app during it", …).
- While an app request runs, the document shell draws a frame around the app mount in every document, Helm withheld or not ([Browser protocol: page port](client-delivery.md#browser-protocol)): a bar with the call's `intent`, which a screen reader announces, and Stop. An act's agent cursor moves to each step's target with a tooltip naming the step; the tooltip hides when the run ends. While the frame's box shows and is not fading out, an app's open catalog Dialog, AlertDialog, Sheet or Drawer has no dim or blur, and its overlay (and the Sheet's full-page layer) takes no pointer (a Tailwind arbitrary variant on the overlay that selects on the frame's box). Only those change: the dialog's focus trap, the `aria-hidden` on the rest of the page and its `body { pointer-events: none }` stay, so the person reads the page through the overlay, and a press on it reaches no app element: it lands on `<html>`, closes the dialog as a press outside it does, and interrupts an act (Interruption below). A dialog whose content is Helm's or Karst's (`data-helm-overlay`: Helm's dialogs, sheets and the classifier question) keeps its dim, blur and pointer. Once the frame starts fading out, the overlay is dimmed and takes the pointer again. For the agent the overlay still covers the page: a `click`, `check` or `hover` on a target behind it refuses `target-covered` (Act run below). Whether a frame shows or not, Helm stacks above an app's modal overlay (the catalog's, z-index 50) and under the frame: the dock's wrapper and the standalone panel at 51 (their `z-51` class, `dock-host.tsx`, `helm-panel.tsx`), Studio's pane at 51 closed and 52 open and its resize handle at 53 (the shell stylesheet), Helm's overlays with their dialog overlays and layers at 60, as is a popper opened after a Helm dialog, for its lifetime, so a Select's list in the agent question modal draws over it (`gen-ui-style.mts`); Helm's roots and overlays take the pointer back from the modal's body block. Catalog overlays centre in the viewport, so the part of an app's dialog, and of an app's popover, menu, select list or tooltip (z-index 50 unless opened after a Helm dialog), that overlaps pinned Studio or the dock's open card is under Helm. A click or Escape in Helm neither closes nor changes the app's dialog, and its focus stays in Helm ([Client delivery: Source previews](client-delivery.md#source-previews)). After a request ends the frame stays 3 s (`APP_FRAME_LINGER_MS`) while the turn runs, so the next app call takes it over instead of flashing it; the turn stopping, the person's input that interrupts an act, and Stop hide it at once, and Stop with no request open only hides it. Stop during a request sends `app_stop`: the request and the conversation's waiting app calls end `stopped-by-user`, the turn goes on, and nothing blocks the tools afterwards. The composer's Stop ends the turn, and with it the request.
- A tool row's body offers the person's misfit and rename answers for a held change (`confirm_operation`), starting from
  the result's `prefilledChoices`, the call's question forms, and the row hold card (`row-delete-confirm.tsx`) for a
  `data_remove` or `data_update` hold: on the call's open `row-hold` question while the call waits, else on a
  `confirmation-required` result, or on an `unknown` one (a lost confirm reply), whose note says confirming again checks
  whether it ran and finishes it. A held row reads as a question ("Change 2 rows in contacts", "Delete 1 row in orders";
  the card's question icon), never as a failure; a declined hold, and a request whose `where` matched no row ("No rows
  matched in orders, nothing deleted", or "nothing changed"), fold like a completed one. The card says that title once
  (only a compact transcript's line, which has none, shows it on the card). A remove shows a table of the rows' cells
  under the fields' labels; an update shows each row's label and, per field the write stores in it (`after` and the
  row's `stamped` dates), its label, the stored value and the new one. An id in a reference field reads as its row's
  label from the plan's `labels`, else as the id; an empty value reads as an em dash; a cut value is marked with its
  full size. One muted line says undo will not restore the old values (update) or bring the rows back (remove). Then
  **Decline** (secondary, only while a call waits; the question's `cancel`) and **Change n rows** (default style) or
  **Delete n rows** (destructive), held to confirm (`HoldConfirm`, on the catalog `HoldButton`): a one-second hold by
  pointer, Enter or Space confirms; a click or a short key press asks again in place ("Confirm: Delete n rows?", Back
  and Confirm). The hold hint is the button's accessible description only. A confirm on a settled hold shows the outcome
  the owner returns. A compact transcript shows the card under the call's line. A body rendered with `consent` false
  shows none of these.
- These forms confirm through `OperationConfirmContext`: Helm's panel provides it, null where the
  conversation's policy refuses `confirm_operation`, and an application chat with no provider above
  confirms through its own conversation. With null, a form shows its `karst confirm` command.
- A streamed call's preview question renders on its row (`PreviewAnswerForm`, `preview-question.ts`): the admission
  subjects grouped by path, "Already allowed" before what is asked, "and N more" beyond the labels shown, and what
  Allow covers with the full count; Allow and Don't allow, which need the listed misfits and rename questions answered
  too; or Answer for those alone. The rename and misfit forms start from the question's earlier answers, and a newer
  question of the call keeps the person's picks for the ids it still lists. It answers through the chat log's own
  conversation (`answer_preview`) wherever `OperationConfirmContext` is not null, and shows nothing where it is null
  (it has no `karst confirm` form). A refusal shows its message. While pending or running, the row of a call whose
  last painted preview had type errors says "Preview has N type errors" ("1 type error"; `PreviewTypeErrorsContext`).
- A `bash` tool row (`bashCardView`, `bash-card.ts`) shows the script, stdout and stderr (collapsed
  past 12 lines or 1,200 characters, with a note when the result is `truncated`), the exit code when
  non-zero, the `edit` outcome as a `source_edit` result is shown, and `discardedPaths`. A coded
  refusal (`refused` or `stale`) shows its diagnostics and the discarded paths they carry. A call
  with no result yet shows the script alone, and a final result that does not decode shows as generic details.
- Project activity (delivery, serving, browser installs, bootstrap outcomes, authoring refusals, confirmations, attach
  and detach) reaches every conversation whose policy shows activity notices (not `reduced`) as notices without
  credentials. A browser failure notice names the page, the component (`slot` or `declaration`) and the cause
  (`causeCode`, and `causeMessage` or `detail`), each quoted with `JSON.stringify`.
- Before a shell-controlled document reload, composer drafts and History and Settings input are
  written to storage. If storage refuses, the reload does not happen and the page says so.
- karstbox's replays (`replays-screen.tsx`, `replay-pick.ts`): while the page lists replays (`KarstboxPageState.replays`), Connect's Replays sub-tab (while no provider runs turns) and the Project panel's Replays row ("Play a recorded run.", in a dialog) show the replays screen; with a provider, or the dock off, the row is the way in. It shows the replays as cards in a grid, two across and two down where the screen is at least 576 px wide (one column below), filling the panel's height (the dialog is up to 768 px wide): each a picture left of its title with a play mark (the replay's `logo` as an `<img>` with an empty `alt`, contained with padding, never inline markup, so none of its script runs here; without one an app window's outline), its description (11 px, 3 lines, whole in a Tooltip), and on the card's bottom edge chips for its turns and recorded model's short name (`replayModelName`: `openai-codex/gpt-6.1-terra` reads `GPT-6.1 Terra`), and a dashed "More replays soon" in each slot of the four no replay fills, wide only. While a pick loads, its card shows a spinner and "Loading…" over its picture, fading in after 250 ms so a quick load shows nothing, and no card changes size. Picking one reads the project status (`readProjectFresh`): a project loads at once (`ProjectChannel.replay`, `confirmed` false) when `.env` holds no key and `conversations` is `none` or `replay` (`isFreshProject`; replays are disposable, so their revisions and app rows never ask), and a status that cannot be read asks; any other asks "Replace this project?" with Cancel, Download full backup (load after a backup) and Replace, both of which send the pick with `confirmed` true; a running turn asks as Reset does. A `replay-status` `loaded` report (the running service loaded it in place) keeps the card's spinner until the replay's chat is open (`opening`, `ReplayMode.ready`), then ends the pick; it closes the Project panel's dialog and toasts "Replay loaded."; a replay that starts playing in an empty transcript brings the dock's Chat forward and collapses an open card (`dockReplayStarts`), not one reloaded mid-run; once the app is at `/` (its Router moves it; without one the document is replaced at `/` and the next Helm opens the replay as after a restart), replay mode disposes its per-replay session (view, checks, stop, notices, composer turn), forgets the page memory and the tab's speed, creates a chat and reads the view again, with no reload. `refused` `edited` (more than replays touched the project) shows "Replace this project?". Every control command carries the `loadId` of the view it came from; a 409 `project-replay-closed` reads the view again and drops the command (no miss, no stop), and a session takes only views of its own load. Loaded by restart, the `reset-done` toast reads "Replay loaded." and the next Helm opens the replay's chat by the rule above; a failed `replay-status` report (the scenario did not arrive, nothing changed) returns the screen to the list.

#### Replay mode

- Replay mode (`replay-mode.ts`, decisions in `replay-model.ts`), in both runtimes: the panel reads the replay control route's view (204 or 404: no replay), and again on each message the open replay chat gains until the view names a `conversation`.
- With a view and no chat selected (`replayOpening`): with no row in the catalogue Helm creates a chat; with rows, the page's first look selects the `conversation` the view names when it is listed, else, while none is named, the newest Helm row with no session file yet (a chat another tab made, nothing sent in it; never an application's or a program's chat), else none. The look happens once per page, when the view and the rows are read and a selected chat's first snapshot arrived, so a remembered chat the service refuses still gets it; a page that looked with a chat selected, or that created a chat for a load in place, selects none afterwards, so the person's "New chat" stays; one pressed before the look is replaced by the replay's chat. While no `conversation` is named, an open chat with no message that the catalogue lists as a Helm chat (`replayTakes`; an application's or a program's chat keeps its model) starts its Pi and sends `set_model` `karst-replay/replay` (no launch preference is written).
- While the open chat's model (Pi's, else its last assistant message's) is `karst-replay/replay`, the view is not stopped and names this chat or none, with prompts left or a turn running, the replay composer (`replay-composer.tsx`) takes the place of the composer and of the setup, shaped as the composer card in each place (Studio, the dock's card, the folded dock): the next recorded prompt (the prompt turn after the chat's user messages; Karst's service sends the continuation turns), read-only where the input is, its text muted; left in the control row the composer's Attach, the recorded model (`source.model`) as its pill and Additional settings, all disabled; right, the speed tabs 1x, 2x, 4x, the Autoplay switch and, in Send's place, Play or Pause (`replayPlayButton`); where the composer is 36rem wide or more, the tabs have a "Speed" label and the switch reads "Autoplay turns". While the button shows Play (before the first Play, paused, or a prompt waiting under Autoplay off), a halo pings around it. Until the page's opening of the replay settles (`replaySettled`: the route's first read answered with none or a failure, or the trouble notice shows, or the first look's select or create finished and the open chat has its first snapshot and, while the replay plays nowhere, an empty Helm chat has the replay model), the dock does not show and Studio's composer place is empty, so neither Connect's replay list nor another composer shows before the replay's on a load or a reload; a load in place keeps it, and the picked card shows Loading until the new replay's chat settles (`ReplayMode.ready`, `ReplayPick` `opening`). Play sends the next prompt (posted as `prompt`, which starts the chat's Pi when none runs, once per turn per page; offered once the last turn's final text painted; its label names the turn, counting prompt turns only), resumes a pause and starts Autoplay. Autoplay is on at load but sends only after Play for that load (a reload keeps it: the tab stores the view's `loadId`, `STARTED_KEY`; a new load waits for Play): the next prompt `autoplayWaitMs` (1.2 s / speed) after the turn and the scripted continuation turns after it settled, while not paused; a turn that settles with continuations left is read again, since the replay may have stopped there. Pause shows while a turn runs, a prompt is on its way or started Autoplay will send the next one; it also stops a live turn's timer (`ReplayPausedContext`). Speed and Pause are posted to the route; the tab keeps the speed chosen for that replay (`sessionStorage`, keyed by `replayIdentity`) and posts it once more on a page whose route's speed differs, since a new start resets it; another replay starts at its own.
- The named chat's results are checked, and the open replay chat's while none is named (a new start's route is unbound and has checked nothing): every finished result of an issued call is read as the recording reads it ([tools/replay](../../tools/replay/README.md)) and compared with its call's `recorded` (`differences`; a difference that only describes the person's tab or navigation, `rendered` or a page run's `ended:` code, agrees, since a replay cannot put its tab where the person's was and later calls are scripted; an `app_act`'s `step-<n>:` codes still differ): a finished result is read once against its call (`replayResults` keeps it by the part, which the reducer keeps by identity), `replayResults` returns its previous results while only the last message changed and none of its calls finished, or when the results it read again equal them, and results equal to the last notify nothing, so a streamed delta checks nothing again. Helm posts `checkedThrough` with the last call of the run whose results are all in (an issued call still without one ends the run; calls never issued are passed over), or, under `onDivergence: "stop"`, `stop` at the first difference, after which "Replay stopped: step <id> (<tool>) differs from the recording." shows above the composer's place; under `continue` it never stops.
- A view older than the last one taken (a read sent before a post's answer) is dropped. A failed post, read or chat start (not one cut short by opening another chat) retries with a doubling delay (a post from the view's acknowledged state); three misses in a row show "The replay is not answering; retrying." on a replay-model chat or while none is named, until one answers. A differing row notes "Differs from the recording: <fields>." in the warning colour; a row whose tab or navigation differs notes "Rendered differently: <recorded> → <replayed>.", "Ended differently: <recorded> → <replayed>." or both joined by "; ", and an `app_act` row whose step the replay answered from the recording "Step <n>'s failure replayed, not reproduced.", in muted text, so only a divergence stands out; a row with both reads one sentence, the note after "; " (`replayRowNote`, `ReplayNotesContext`).
- Between a settle and a scripted continuation's start Helm reads the view every 300 ms, so a replay the service stopped there ends the turn; the reads end once the view shows the replay stopped or playing in another chat. A turn the person stopped: while it runs Helm reads the view every 300 ms until the `stop` hold names it, then sends `cancel` to the replay's conversation once per page (after a failed cancel Helm reads the view, again after a failed read, and sends it again only while a view of its load shows the hold), as the Stop button does, so Pi aborts the turn and records the aborted message. Failed cancels and their reads count as misses toward the notice above; it clears when a cancel succeeds or a read shows no cancel due, not when a read still shows the hold.
- After the last turn or a stop, and in a replay-model chat the view does not name, the pointer to Connect or the composer returns; with a provider signed in, the chat's draft holds the launch model (`handoffModel`), so the next Send switches the chat to it.
- Replay answers and repair (`replay-answers.ts`, `replay-repair.ts`): each question of the named chat that a call opens while the replay plays there is answered from that call's `answer` in the view (`replay-answers.ts`; the question's `toolCallId` names the call by its issued id), once per question id per page, in the order the questions open: a `choices` question submits `answers` or skips, a `program` question submits `value` (the decoded `encoded` result's value when present) or cancels, a `row-hold` confirms through `confirm_operation` (taken only when the reply's status is `saved`) or declines (`cancel`), each 1.5 s / speed after it opens and, when that ends during Pause, at Play; with Autoplay off each is held instead: the replay pauses at it until Play, or, for a `choices` question, its form's Done, which shows the recorded answers chosen and fixed (`ChoicesForm` `fixed`: no change, Skip or "Use your defaults") and plays on as Play does; a `preview` question posts `asked` as it opens and gets `answer_preview` at once, paused or not, with `consent` exactly when it asks admission and the recorded choice or rename answer of each id it lists; taken, `answered` posts the ids it gave (replaced, none).
- Commands go to the conversation the replay plays in. While the replay plays in the open chat, that chat's question cards and dialogs are `inert` (`HelmQuestions.locked`), and the log scrolls such a card's top into view as it opens and holds it there (`BottomFollower.hold`: no scroll or new work resumes following) until the card closes or stops being answered (the replay stopped). An answered `ask_questions` result whose `answers` differ from the recorded ones is an `answers` difference (D4).
- A question that names no call, a call with no answer or one of another kind, and a refused answer show "Replay stopped: step <id> (<tool>) <why>." (or "Replay stopped: a question matches no recorded step."), post `stop` and cancel the turn, whose call would wait for the person; a question that closed first, and a preview answer refused `changed` (a newer question replaced it), are not refusals.
- A turn a reload or restart cut off (D27: the named chat's last prompt was not sent from this page, no Pi is attached, its run did not end: no `karst-turn-end` record follows the prompt and the last message but such hidden records did not end the turn as `stop`, `aborted` or the replay's stop error (`cutOffTurn`), and no result differs under `stop`) plays again: Helm rewinds the chat to before that prompt with Rewind's project restore (a restore that asks the person fails), posts `uncheck` with the turn's first call once the rewound chat arrives and offers the prompt again; app rows stay. A run counts from its user message or its `karst-continuation` message; a continuation turn cut off, or one still due after the last run ended while no Pi is attached, cannot be sent again: Helm posts `stop` and shows the interrupted notice below. A failed step posts `stop` and shows "The replay was interrupted. Load it again to restart."; a stop meanwhile ends the repair.
- While a stop's notice shows, the named chat's log hides the stop-line message that ended it (`withoutReplayStopLine`), and no automatic continuation follows a `karst-replay/replay` answer that ends with the stop line (`readContinuationTurn`).

#### Dock

- The dock (`dock-host.tsx` binds `dock-model.ts` to `helm-dock.tsx`) shows the agent's status and a chat on the page's bottom edge, beside Helm on any tab or alone while it is closed. Each panel's `PanelBody` portals it into the `[data-helm-dock]` host ([Page structure](#page-structure)) in a fixed wrapper, so it shares the panel's binding, selection, drafts and application access. Settings' "Dock" turns it off. It is up to three level, full-width sheets in one fill, each with a hill that is its tab (`dockSheets`), left to right (`dockTabs`): Chat, unless no provider runs turns and the chat is empty (no message and no replay playing, `dockChatEmpty`; a chat still loading counts as empty); Connect (`plug`), while no provider runs turns, a replay playing or not; and Quick settings. The home tab is Chat while it shows, else the first (`dockHomeTab`): karstbox's first visit shows Connect and Quick settings, a replay adds Chat, a sign-in removes Connect. A selected tab that goes leaves the home tab in front (`dockFrontTab`) and comes forward again if it returns while the card is open. Chat comes forward when the setup's sign-in connects and when a replay starts playing, which also collapses an open card; a sign-in in Quick settings leaves it in front. The sheets: the first hill rises out of the left wall, the next overlaps it, and the selected sheet is painted in front, so the others show only their hills. From 640 px of the part a wide status hill rises out of every sheet's right wall and holds the strip: the line, its actions, Minimize (hidden while minimized or floating) and Expand or Collapse, and a click on the strip outside its buttons toggles the card as Expand or Collapse does, or restores a minimized dock to collapsed (`dockToggled`); a person's expand focuses the composer, or Collapse under the turn columns once the chat has a turn, where the focus would raise the resting composer (`dockExpandFocus`); below, the strip has its own row under the hills. Only a narrow dock's strip holds Open Studio; beside a wide one the chrome's launcher opens Studio. A hill behind brings its sheet forward and expands the card; the front hill toggles the card as the strip does; a switch only repaints. While the card is open, a person's press or key in the application (`[data-project-application]`) collapses it (`dockCollapsesOnInput`, over `isPageInterruption`); the agent's driven input is untrusted, so it never does. While the agent overlay shows (a frame or the follow bar) the frame colour outlines the dock: each sheet's outline is stroked 6 px under every fill, so 3 px shows around the hills and the panel and meets the frame where the dock's sides reach the screen edge. The front tab is per tab in `sessionStorage` (`karst.helm.dock.tab`), Chat by default.
- Connect (`connect-provider.tsx`) is the setup ([Panel and composer](#panel-and-composer)): its sub-tabs sit in the strip before the line while the card is open with Connect in front (the tab's `strip`, `ConnectStripTabs`, as Quick settings'), its panel scrolls in its own scroller with the log's edge fades. Collapsed with Connect home, the dock shows its summary (`ConnectSummary`, the tab's `collapsed`), in a card as the folded composer's place while a login is required: a plug tile (not below 640 px), "Connect a model" over "Sign in or add an API key to start." and Connect; where karstbox offers replays, the line ends ", or watch a replay." and Replays (its label not below 640 px) comes before Connect. Replays brings the Replays sub-tab forward, Connect a method's (the person's last, else Sign in), and either expands the card onto Connect. While a login is required and no replay plays, the folded composer's place shows Connect's card (`ConnectPointer`, as the summary) titled "Connect a model to continue", in a card of its own fill and border inset 8 px on every side; its Replays and Connect expand the card onto Connect. Open, and in Studio, the composer's place shows that card at its own height, title wrapping, its buttons sharing a row of their own where the card is under 512 px wide (Studio's panel); the transcript over it shows the empty chat while it has no message. While the dock stands on the screen's bottom edge (not floating), these cards run down to it, without bottom inset, corners or border, as the composer's card.
- Quick settings (`quick-settings-panel.tsx`) has two sub-tabs with Studio's tab icons, Settings (`wrench`) and AI (`bot`), as wide as the wider label, in the strip before the line while the card is open with Quick settings in front (the tab's `strip`, `QuickSettingsTabs` `compact`, tied to the panels by `quickSettingsIds`; a press between them does not toggle the card), the one in front per tab in `sessionStorage` (`karst.helm.dock.settings-section`), Settings by default. Open in Studio, a 24 px round frosted chip (translucent fill, blur, border, shadow, muted 11 px text) with the Studio launcher's icon (`PanelLeftOpen`), floating 12 px from the panel's bottom and left edges over the scrolling sections, which end clear of it, and hidden while Studio is open, opens the Studio tab of the sub-tab in front. Each sub-tab's sections flow into as many 420 px columns as the panel fits (two in a full-width dock), top to bottom; a section never splits across columns and a notice spans them all. Settings, mounted on its first show, holds Settings' restart banner, App Appearance section, Studio's Appearance and Dock chat rows (not the Dock switch) and the Project section's Download Solid app, Deploy and Restart, re-reading export availability and Deploy's status each time it comes into view. AI holds the AI tab's Agent, Classifier and Routing sections (`AiSettingsSections`) and the Providers section (the AI tab's Karst row first where the setup has a Karst tab, its keys read each time the AI sub-tab comes into view; then `dockProviders`: the signed-in providers, then the preferred ones, the one whose sign-in runs and those added here, then Add provider, the AI tab's popover (`add-provider-picker.tsx`) of the rest, while any is left) through the AI tab's sign-in (`provider-sign-in.tsx`). It reads settings as it mounts, each time it comes into view and after another panel's read (`host:settings-changed`; a change during its own read or command re-reads once that ends), and only its writes announce one; until its first read lands its sections show loading or that read's failure. A reload (not a back/forward cache entry) cancels its running sign-in and says so there once it first shows after the load: the mark (`interruptedLogin`, `providers-model.ts`) names where the sign-in began, so only Quick settings or only Studio's AI tab shows it and clears it.
- Placement (`dockPlacement`): it hides while switched off and where the part of the viewport Helm leaves is under 360 px; it shows beside Helm on every tab, Chat too. That part starts at Helm's shown right edge (`helmShownWidth` of the aside's `data-mode` and `--host-helm-width`), or while Helm is closed at the standalone side panel's (`data-standalone-edge` on `[data-helm-side]`; 0 without one), read again on `host:helm-shell-changed` and on resize. It does not make room for the launcher. The wrapper moves to a new place in the dock's resize time and easing (`RESIZE_MS`), so the dock's centre glides with its width when Helm opens or closes; not in the first frame it shows, nor under reduced motion. From 640 px of it the collapsed body is 60% of the part, 640 to 880 px and at most the part less 16 px and 30 px on each side (`dockSheetsTabWidth`), the left one for the skirt, centred, and under the columns layout never wider than the open card (`dockSizedPlacement`), so opening never narrows the dock; below, the dock spans the part and the card opens as a sheet. The card's body is 960 px wide, or the part less the skirts and 32 px (`dockSheetsCardWidth`). The open dock is one height on every tab, `min(50vh, 480px)` on the desktop and `65vh` below 640 px, never shorter than its hills and strip nor taller than the viewport (`dockSheetsCardHeight`); each panel scrolls inside it, so a tab switch or a change in content never resizes it; its top edge fades over 48 px while content is above the view (`createEdgeFades`). Hidden, the wrapper is empty and no card mounts. The dock keeps its own `turnActivity` list, computed only while it shows, which shares the transcript's build of the same state.
- Over an empty page the wide dock floats, unless `localStorage` `karst.helm.dock.centring` is `false` (Settings has no row for it), collapsed or open (a minimized one stays on the edge), its middle at the viewport's (`centred`). The page is empty (`pageIsEmpty`) while a release runs in the application mount (`data-project-version`) and the mount holds no media, drawing, frame or form control and no text but whitespace (script and style text aside; hidden content counts): the empty starter's bare `<main>`. While no release runs (loading, held, stopped) emptiness is not known (`pageIsEmpty` null) and the dock keeps its place: it starts centred when the document marks the dock's host `data-helm-dock-empty-page` (an untouched empty starter, [Client delivery](client-delivery.md#gateway)), else where the last check left it (`localStorage` `karst.helm.dock.empty-page`), and the load's first answer moves it at once, so a reload of an empty page shows it centred from its first frame and a stale guess does not glide. `watchPageEmpty` checks once on show and then once per frame after the mount's content or `data-project-version` changes, only while a wide dock shows. Floating, the left skirt and the right wall's foot turn into 24 px rounded bottom corners, the sheet's bottom edge closes, the card's clip rounds with it and the open card's composer keeps 10 px from that edge while every panel reaches it; the load's first answer, floating, focuses the dock's composer when nothing else holds the focus; after that first answer the box glides between the two places, lift and shape together, in the resize time (`RESIZE_MS`), at once under reduced motion. A narrow dock never floats. A double click on a blank spot of the application's page minimizes an expanded or collapsed dock that does not float (`dockPageDoubleClickMinimizes`): not on a control or field (`DOCK_PAGE_CONTROL`), nor on a word it selects; the word a browser selects beside a blank spot clears.
- The line (`dockLine`), first match wins: the agent frame's intent with Stop; the follower's text with Stay here, plus Show page while the overlay panel is open; "No model provider connected" while a login is required; "Needs your answer" while an open question or an open classifier question waits, with a choices or classifier question's first line; the live step while a turn runs, with Stop unless the collapsed pane is the turn's card, which has it (a replayed turn's card has Pause, so the line keeps Stop); a failed or stopped turn's stop note, with Sign in when its provider refused the login (`providerErrorKind` `login`; Karst keys, which opens the Providers panel with its Karst row open, for `karst`) and Retry, or Continue on a stopped turn, while the cards offer it (`ChatRetry.reply`); the last turn's card title; before the first turn, while a replay plays in the chat, "Replay" with a play circle and the replay's name (`ReplayViewV1.name`) after it; "Idle" with a dashed circle (this line and "No model provider connected", which shows a plug, are muted, text and icon; a live turn's line shows its step's icon, and the frame's intent a blue dot, its halo pulsing), or "Loading chat…" while the conversation loads, after the load's first 500 ms (`DOCK_LOADING_QUIET_MS`), which leave the line blank so a fast load shows no loading flash. Queued messages count on every line. One `role="status"` region outside the tab and the card announces it. Stop stops the frame when one shows, else the turn. Retry runs the cards' Retry; a refusal also shows as a toast. Sign in brings Quick settings forward on its AI sub-tab with the card open, reads settings, lists that provider's row whatever its kind and starts its one method (`dockSignInMethod`; a subscription's warning first); a provider with two shows its row for the person to choose. The request is taken once, so a remount does not start it again.
- Chat's sheet holds the conversation's log and Helm's full `Composer` (its input text `--text-lg`, 18 px, against Helm's 14 px, collapsed and open; a draft taller than the input scrolls up to the card's border and, while text is hidden below, fades out from 48 px above the control row through it, so it shows faint behind the row; collapsed, it also fades its top 32 px while text is hidden above; the caret stays above the row) under its own `ChatProvider` over the panel's controller, so its picks and caret are its own; dictation, the `@` picker and the editor-request offer are per composer, and drafts, editor settlements and the blank-chat startup are page memory that both composers share. The card mounts with the dock and its log on the first expand. Open, the composer floats over the log's bottom edge, as Studio's does. Open, the composer's card has the chats horn in its top-left corner (`dock-chats-horn.tsx`, the card's `corner`): a 22 px tab, the first tab's hill, rising out of the card's left wall (that corner is square under it) in the card's fill and border, in flow above the card so the floating composer's height and the log's end padding include it, absent under an open `@` or `/` list; the ideas row right above keeps its place beside it and leaves the horn's width free at its start. Its button (left and right arrows) opens the chat picker upward, whose search row also holds New (`select(null)`); a pick or New focuses the composer. The horn's row beside it and the card's top padding let presses and the wheel through to the log. The dock and Studio share the selection and one picker model, so a pick in either moves both and a rename or delete in flight blocks a pick or New in both; each popover's search and edit form are its own. That log mounts no chat form (a choices, program, preview, row-hold or classifier form) of its own: the panel's log mounts each once, and while the dock shows with its card open (`dockShowsQuestionForms`) the form's element moves into the card log's place for it (`createQuestionRelay`, `RelayedForm`), and back when the card collapses or hides, so a question shows in one place and keeps its input.
- Chat's sheet shows turn columns (`dock-turn-columns.tsx`, rules in `dock-columns.ts`) in place of the log while the card is open, Settings' Dock chat is Horizontal, the chat has a turn and the dock's part has room for two turns' card (`dockChatLayout`: 998 px, never the layout below 640 px). One column per turn of the transcript (`turnActivity`), oldest on the left: the focused turn full (the room the row leaves), the turns beside it cards, the rest spines; further spines become cards, nearest first, while the row fits, and past that the row scrolls sideways. The last turn has the focus; a click on a card or spine, or Left and Right, moves it, and the pick holds until a new last turn arrives or a message is sent (`dockColumnsFocus`); a turn that starts waiting on a question takes it. The card is as wide as the turns want (`dockSheetsColumnsCardWidth`), within the part; the collapsed body takes that width while it is narrower than its own. A spine and a card take the turn card's title where it names the turn (a plan's title, a finished turn's step summary), else the request's first line; a card titled so shows its request muted under a rule, then its answer's line in the foreground colour; above the answer a finished turn's card has a status pill (`dockCardStatus`) in place of the plan's count as its line: "Stopped", or "Stopped at 1 of 3 tasks", on the warning surface after a person's stop, a provider error's sentence, else a plan's count muted ("3 of 3 tasks"); a stopped turn's state dot is orange. A full column's head holds the turn's number and the turn card's header; its body the request, the plan's tasks (`TaskList` `flush`, flush with the column's edge), the steps behind an "N steps" disclosure (open while the turn runs), the answer and its Sources rows, an open question's form on its step, and at the end of the last column, muted, a sent message the log does not hold yet. The request is a "You" block with the bubble's square corner and Rewind and Fork; its text is at most four of its own line heights tall, paragraph gaps counted, and a longer one ends there in an ellipsis: a click on the block (not one ending a text selection or on a link) shows all of it, and a caret first in its actions' tab shows all or cuts it again. A running turn's column follows its newest output; a finished turn's opens at its answer's start, later where it was read to, and a column keeps its scroll place and open steps while it is a card or spine. The row lays out at the width the open card settles at (`--host-helm-dock-columns-width`, which the dock sets as its glide starts), centred in the card, so the card's glide open only reveals it; the collapsed dock hides the row and it keeps its sizes, and a column's width glides only once the row has had a width.
- Under the turn columns the composer's place (the composer, a replay's bar or the pointer to Connect, one helper: `createCardRest` in `@karst/chat/card-rest`) floats at the bottom centre, its fill 80% opaque so the columns show through faintly, and, once the chat has a turn, rests (`dockComposerRest`): 380 px wide, or while its ideas row shows the width that fits the row on one line up to its open width (`ChatCardRestReport.width`, `ideasOneLineWidth`), and lowered so the sheet's edge cuts it under its first row, as much space under the row as above it, its action raised into that row (Send, and Stop beside it while the turn can be stopped; Play; Connect), the input's text kept clear of it; the pointer to Connect then shows "Connect a model" and Connect alone. With the focus, or once the pointer stayed over it 250 ms other than over its ideas row, its raised action or its chats horn (`REST_HOVER_KEEPS`), it rises and widens to the collapsed composer's width (`dockSheetsComposerWidth`, the collapsed body's inside; both keep 12 px side padding), so opening the dock keeps the composer's width and place, except over the raised action, which takes its click in place: until the next press elsewhere or non-modifier key, the focus a press on it brings neither raises it nor holds it open; it goes back 250 ms after the pointer leaves unless the focus is in a field or came from the keyboard (a pressed button's, such as Play, does not hold it), and at a press elsewhere, whatever its draft holds. An accepted send lowers it at once, the pointer over it or not: the focus leaves it (a card that rests returns the focus to its input only after a refused send, `ChatCardComposer`) and it rests once it may; a refused send's error holds it open. What needs the person and would hide holds it open (`composerMayRest`): an error or notice under the input, a failed or unconfirmed send, an attachment preparing, a dictation, an open menu, a selection of an element the person started (not Ctrl's held one). The columns end clear of what the place shows: its band while it may rest, else the row's height.
  A finished turn whose last save History lists (`createSavedRevisionReader`, by `ActivityTurn.savedRevision`) shows `#N` in its column's head, with View revision, or Back to latest on the column of the revision the app serves (`status.active`), else the latest's, while History is in historical mode (both send its `view_revision`); a revision followed only by revisions Karst alone made (origin `karst` or `library`) counts as the latest (`SavedRevisionReader.current`, one revisions page per new latest), so in latest mode its column shows the chip alone; a revision History selected but holds keeps View revision, and its column says "Couldn't show #N." (History's bar says why) until History's selection changes (`heldTurnKey`). The buttons are absent, the chip alone, while a turn runs, any view on the page or a send's return runs, History's status is unknown, a replay plays, or the turn's revision is the latest and already shows (`showAppOffered`).
- Collapsed with Chat in front, the card's one composer is folded (`ChatCardComposer` `folded`): the panel's controls row on one line, the picks note truncated, over a one-line input that grows with a multi-line draft, then scrolls, without the card's fill, border or shadow. Chat's sheet, hill and panel take the composer's fill (`--chat-message-fill`) while collapsed, or keep the dock's surface while a login is required (`HelmDock` `loginRequired`). The rows above the card (ideas, notices, an editor request) and the record rows still show, growing the collapsed box (`onFoldedHeight`): the rows the composer mounts with (the starter ideas) set the box's first height, read at mount, and a row that appears later grows it in the resize time. A send keeps the dock collapsed. The composer unfolds in place, draft and caret kept, when the card opens and when it asks for the card: a caret move or key, a second line (newline or wrap), the `@` or `/` list opening (`dockComposerUnfolds`); on a change, a typed second line or an added attachment (not a switch to another chat's draft), a new refusal (a send, the context or a pick) or a record row appearing (`dockComposerChangeUnfolds`); not while Helm is open on Chat, whose composer shows the same draft (`studioShowsChat`). Folded, a running dictation finishes. Collapsed, the home tab is in front whatever the selection; a collapse, a minimize or a change of home while collapsed selects it, so the collapsed dock holds the composer, or Connect's summary while Chat does not show (`dockSheetsTabHeight`); below 640 px the strip's row sits between the hills and it. Minimized, the dock is the hills on the screen edge, the home tab in front, plus that row below 640 px (`dockSheetsMinimizedHeight`), its card inert. The card's model picker Sign in opens Quick settings' AI sub-tab with the card open. Escape collapses the card unless a Helm overlay is open; Open in Studio collapses it (a minimized dock stays minimized) and shows the Chat tab at the latest turn, its composer focused. The card expands itself with Chat in front once per waiting question (`dockAutoExpand`, keyed by the tool call id or classifier turn id; not for a question a playing replay answers under Autoplay), and Chat's hill carries a dot while that sheet is behind. An open question first seen while the dock hides, is minimized (its line says so) or Helm is open on Chat counts as seen; a person's collapse, minimize or switch to Quick settings holds until the next question. Hidden, the dock reads only open questions, the cheap key, so a classifier question started meanwhile expands the card when it shows. The state (expanded, collapsed or minimized) and the last key it expanded for are per tab in `sessionStorage` (`karst.helm.dock.state`, `karst.helm.dock.seen`), so a reload keeps both with the front tab.
- The collapsed Chat pane is the last turn's card instead of the composer (`dockPaneRole`, `DockTurnCard`) while that turn runs, or has ended and holds; every shown turn has one, titled as a full column's head (`dockTurnTitle`). From a send until the log holds the sent message (`dockUnheldSend`, the sent message a transcript shows muted; not while a classifier turn runs or a replay plays), the pane is that send's placeholder (`dockSentTurn`): a running turn of that message alone, "Starting…", its clock from the send, which the log's turn replaces; the send ends the person's request for the composer, and a refused send drops the placeholder. The composer keeps the pane while its draft has text or an attachment, while the person asked for it and while a login is required. The person asks with the card's main button or a character typed on the card, which lands in the input; the request ends at a send, and when the focus moves or a press lands outside the folded composer, Helm's overlays counting as inside. The main button (`dockCardPrimary`) is Steer, Reply once the turn ended, or Answer while a question waits, which expands the dock instead. A finished turn's card holds (`dockHold`) only if the dock saw the turn run, in this page and chat, and at its end the dock was not expanded and the person did not have the composer; expanding the dock or taking the composer ends the hold for good. A replayed turn's card covers the replay's bar the same way, whatever the draft: Pause or Resume stands at Stop's place, the main button is Replay, which brings the bar back with the focus in it, and no card holds while a recorded prompt is left (`ReplayPhase.left`), so the bar returns at the turn's end with the next prompt and Send. Once the last prompt's turn ends the pane is a finished chat's at once: its card holds with Reply, though the replay reads as playing until the connection and the paint settle (`PAINT_SETTLE_MS`).
- The card covers the folded composer's field row, which stays mounted, hidden and out of the focus order; the rows above it still show, focus in the field moves to Steer or Reply, and Chat's sheet takes the card's fill. The card (`dockPaneCardText`) is the transcript card's header on one line (`dockCardText`), under a plan the plan's title, or for a turn without a transcript card its live step, "Answered" or "No reply" over a finished turn's answer line; then a running plan's task in progress with its place ("2 of 5"), or the done count between tasks ("1 of 3 tasks"); for a finished turn the answer's first line of words without Markdown marks (`dockAnswerLine`), which expands the dock when pressed, else a plan's done count, and in that line's place Deploy's status for the revision the turn saved while it has one. The title is a button that expands the dock, as the answer line and Answer do; under the turn columns that expand puts the card's turn in front, replacing a column the person picked earlier, and moves the focus to that column's body once the box settles. Its buttons: Steps, which shows the turn in the dock's side panel while that has room; a finished turn's Deploy controls and Open tool buttons (`ActivityCardActions`); Stop, the turn's, at the composer's Stop position while the turn can be stopped; and the main button over the composer's two send buttons. The card reads its text, the turn's `live` and the replay's pause through memos, so a streamed delta that leaves what it says alone re-applies no button's props. The dock host gives the card's Steps the log's image reader (`createSentImages`), one per log while the dock lives.
- While it shows, a dock holds `data-helm-dock-shown` on `<html>` (`holdHelmDockShown`, counted per document, so either panel's dock keeps it), and the shell hides the frame's tab, the follow bar and the overlay panel's bar, whose `karst:agent-overlay` detail the line reads ([Client delivery](client-delivery.md#browser-protocol)). The wrapper is at z-index 40, under Helm's popovers and the open Studio pane (41, so Studio's side panels overlap the dock; its resize handle is 42), and above the agent frame's layer while the agent overlay shows (a frame or the follow bar), so the frame's edge goes under the dock, whose outline joins it, and the overlay panel's Show page and Stay here stay reachable. The chrome shows its launcher, the dock's Chat hill alone (`dockLauncherPathData`, the dock sheet's fill, outline and shadow) with Lucide's `panel-left-open`, standing on the bottom edge with 12 px of its 100 past the left edge and its icon where the dock's Chat icon sits, while Helm is closed and no panel is pending (`data-helm-panel-pending`, [Standalone panel](#standalone-panel)), unless a narrow dock shows (`dockLayout` of the viewport), which carries Open Studio itself; closing Helm with focus in it focuses the dock's Open in Studio button when a narrow dock shows, and the chat handoff targets that button before the launcher. Under `<html data-karstbox>` the chrome also shows a GitHub link to `https://github.com/gnovotny/karst` (tooltip and name "Github"), the launcher's hill mirrored with GitHub's mark (`GithubIcon`; it and the URL are `@karst/catalog/internal`'s) at the bottom-right edge, while the launcher's rule allows it and no overlay Studio shows. While the agent overlay shows, each shown hill stands above the agent frame's layer (`data-helm-raised` on `<html>`, `holdHelmRaised`, which a raised dock holds too and under which Helm's popovers and side panel rise above them) and the frame colour outlines it as it does the dock, so the frame's edge goes under the hill and its outline joins it.
- The tallest narrow dock's height is `--host-helm-dock-height` on `<html>`, written once per change; it raises the application's toasts (the catalog Toaster) and Helm's below 640 px. Helm's toasts have their own region (`HELM_TOAST_REGION`, `helm-toaster.tsx`) and stand right above the application's at the bottom right (`--app-toasts-offset`, which the application's Toaster sets on `<html>`). The tallest shown dock's covered height (`dockCoveredHeight`: the open card's height, else collapsed, the folded composer's growth included, or minimized; 0 while it floats over an empty page) is `--host-helm-dock-inset` on `<html>`, written once per change, the application mount's bottom scroll padding. The tallest shown dock's rest height (`dockRestHeight`: collapsed, the folded composer's growth included, or minimized; collapsed while its card is open, so an opening card resizes no page beyond the collapsed dock it closes to; 0 while it floats over an empty page) is `--host-helm-dock-rest` on `<html>`, written once per change and unset while no dock shows; the catalog theme's full-height utilities end above it ([Styling](styling.md#catalog-css)), so the bottom row of an `h-dvh` page shows above the resting dock without scrolling, and an application's fixed overlay sized by one stops above the dock too; a catalog sidebar's background runs under the dock and its content is padded by the rest height, so its footer shows above it. An application's own fixed-position content at the bottom edge stays under the dock.
- While the dock covers the bottom edge, `watchDockRoom` (`dock-room.ts`) measures the room the page needs to scroll its lowest content inside the covered span (`dockCoveredSpan`: the collapsed body or the open card, with skirts; a narrow dock's whole width) clear of the dock: content is an element with text of its own or no element children, a replaced element or control, a box that clips overflowing content, whose inside is not read, or a card: a box that paints a background, a bottom border or a shadow, narrower than the mount and ending above its flow's end, so its padding below its text counts (a band across the page or a painted root does not; a box's style is read only when its bottom is below the lowest content found so far); the room is 0 unless that content's bottom plus the covered height passes the greater of the end of the mount's flow and the mount's own height (`clientHeight`); then it is that sum less the flow's end, plus 16 px (`DOCK_ROOM_GAP`) so an unpainted box's padding and border below its text clear the dock, and 0 when nothing reaches under the dock, so a full-screen root with short content does not scroll, nor an `h-dvh` root that ends above the resting dock until the open card covers its end. It scans after layout, at once after a change of the covered height or span, and after a change to the mount's DOM (child list, text) or to the size of the mount or its children, at most once per 100 ms, and writes `--host-helm-dock-room` on `<html>` only on a change; the shell stylesheet draws it as a spacer after the root (`::after`). The spacer lies after the root, so no element of the application paints it: a scan that finds room also reads the colour the page shows along its bottom edge (`dockRoomFill`), the opaque `background-color` of the innermost box that ends the mount's flow at its parent's full width, from the root down through at most 6 boxes, passing over fixed layers and see-through colours and reading no background image; `--host-helm-dock-room-fill` on `<html>` holds it and the spacer paints it, transparent without one. The page's colours change without a change to the mount, so `COLOR_MODE_EVENT` scans again and the end of a `background-color` transition under the mount reads the fill again. The watch starts and stops only with the cover (`followDockRoom`), so a change of the dock's state never unsets the room. A room a change of the cover set glides: `--host-helm-dock-room-glide` holds the spacer's height transition (the resize's 200 ms and easing) for one resize, none under reduced motion, so a page scrolled to its end follows the dock's edge as the card closes or the dock minimizes.

### Next-step ideas

After a Pi turn in a Helm or application chat ends clean and saved, the service makes one model call
and shows up to three ideas for the next request above the composer (`next-steps.ts` in
project-service, `nextStepsAfterSettle` in `helm-session.ts`).

- The setting is `nextSteps` in `classifier.json`, default on. AI shows it as the Agent section's Suggest next steps row, shown without classifier models, so a provider with no classifier models can turn it on; the browser runtime neither shows nor wires it.
- Only an `agent_settled` after an `agent_start` reads the run: every turn of `turnActivity` from the run's first `agent_start` on, since Pi runs a steer or follow-up waiting after a `stop` reply in the same run. A classifier turn, an open row, an open question in any of them, a last assistant message that did not stop `stop`, or `aborted` on the settle clears the ideas at once; a failed attempt Pi retried does not. A clean run saving nothing keeps them; one that saved is eligible.
- An eligible turn calls only when the conversation's owner is `helm` or `application`, it is idle with its context ready, the browser holds the attachment, the host queue is empty, no question, dialog or classifier wait is open, and a client is subscribed. Otherwise its ideas clear.
- The call runs on the provider of the turn's last assistant message, never another, with that provider's row in `NEXT_STEP_MODELS`; no row, no credential or a reply ending in `?` makes no call. It goes through a read-only `ModelRuntime`'s `completeSimple` in the Pi Worker with 500 output tokens, no retry, no cache and a 30 s timeout, outside the run and outside `busy()`. Its context is `projectClassifierConversation` text: no tool calls or results, thinking, images or host blocks.
- A new turn, a send, a `replace-conversation`, a classifier turn starting or the child's close aborts the call, and an answer arriving after the messages changed is dropped. A failed call, or one that did not stop `stop`, shows no ideas.
- Each settle that reads the setting on writes one `next-steps` activity note: a closed reason (`superseded` for an aborted call) and, for a call, its model, tokens and `usage.cost.total`; never prompt, reply or error text.
- The composer card shows the row (`nextStepsShown`), led by a lightbulb icon, in Helm and in a full `<Chat>`, when ideas exist, the draft is blank, nothing is sending, queued, asked, edited or waiting, and the connection is idle with context ready. Folded and while a host offers a rest the row is smaller (zoom 0.85) and keeps to one line, each label shrinking to an ellipsis; an idea's tooltip shows its prompt. A click fills the draft and focuses the input, never sends.
- Starter ideas: while the history status names the project an untouched `empty` starter (`BrowserHistoryStatusV1.untouchedStarter`), Helm's composers offer, for a chat with no message and no ideas of its own (`rowIdeas`), three of ten fixed ideas adapted from the live briefs (`starter-ideas.ts`), picked once per page.
- Ideas live only in `HelmState`: a reload within the client grace keeps them, a child's retirement or a service restart loses them, and nothing is stored.

### Chat titles

A new Helm chat is named from its first turn: by the title of the first plan that turn sets, or
else by a cheap model's title for its first message (`chat-titles.ts` in project-service,
`titleChat` and `titleNewChat` in `helm-session.ts`).

- The setting is `chatTitles` in `classifier.json`, default on; AI shows it as the Agent section's
  Name chats row. It turns off the model call only: a plan's title names the chat with it off.
  Both runtimes wire the call (`chatTitleModels`), karstbox over its Pi profile.
- A child watches at most once, from the first live user `message_start` it sees, and only when the owner is `helm`, the
  chat has no name and that message is the chat's only user message. A renamed chat, a named parent's fork (`<parent>
  (fork)`) and a resumed chat with earlier messages watch nothing; a fork of an unnamed chat taken before any message
  watches from its first send. A `classifier-only` turn gives Pi no user message, so it watches nothing; neither does it
  get ideas, which need a saved agent turn.
- The first `update_plan` call that turn completes with a decoded plan names the chat with the plan's title, cleaned as
  a reply is (`cleanChatTitle`), through `set_session_name` (`giveName`), with no call and no note. A first turn that
  settles (`agent_settled`) without one asks the call; a later turn's plan names nothing.
- The source is the person's first request: the first user message or an earlier classifier
  record's request, without host blocks, whitespace collapsed, at most 1,000 characters.
- The call runs on the chat model's provider's row in `NEXT_STEP_MODELS`, through the same port as
  ideas, with 30 output tokens, no retry, no cache and a 30 s timeout, outside the run and outside
  `busy()`. The reply's first line, without a `Title:` label, quotes, emphasis or ending punctuation
  and cut at a word to 60 characters, becomes the name through `set_session_name` (`giveName`).
- A name given meanwhile wins: a `set_session_name` ends the watch and aborts the call before it
  reaches Pi, and a title is dropped when the chat has a name by then. The child's close aborts the call. A failure, a timeout or a reply that did not stop `stop` names nothing.
- Each call writes one `chat-titles` activity note: a closed reason and, for a call, its model,
  tokens and `usage.cost.total`; never the message or the title.

### Render evidence

Every conversation child keeps a record of what its subscribed pages reported (`RenderEvidenceState`, `render-evidence.ts`), and answers a saved project write's question: what those pages showed of the save and what failed (the result's `rendered`, `SourceTargetRenderedV1`); the same record keeps the event log app results return. No automatic turn follows a page failure: one a page reports outside such a question shows only as a browser failure notice ([Panel and composer](#panel-and-composer)), in the shell under History's Conversation activity and in the standalone panel below the transcript; it opens no row in the turn.

- **The record.** From activity, each `serving` (the accepted record and its promotion cursor, in a ring of 32,
  `SERVING_RING`) and each `delivery-held`: the record's newest hold, its code (KST_PROMOTION_STATE_FAILED for one that is not a diagnostic code, which then heads the message) and its message cut to 240
  characters, kept only while the record has no `serving` row or when its `refusedPromotion` names the newest
  row's cursor. A `delivery-held` with `supersededBy` (another accepted record was current when delivery held this
  one, as KST_DELIVERY_INTEGRITY_FAILED `receipt-mismatch` does on a superseded re-entry) is no hold: it marks the record superseded. The subscribed clients are the gateway's client ids subscribed to the conversation
  (`HelmSessionSet.publishSubscribers`). A render report the gateway keeps
  ([Browser protocol](client-delivery.md#browser-protocol)) reaches the conversations its client, or the client its
  document replaced (`reloadedFrom`), is subscribed to (`HelmSessionSet.renderReport`); each record keeps one row per
  client with its newest cursor (a late report for an older cursor of the same epoch is dropped), in a ring of 16 that
  drops the oldest (`RENDER_REPORT_RING`); a row keeps the gateway's `serverCaught` (errors an app `Errored` caught in its SSR) through its client's later report at that cursor.
- **Counted pages.** The clients subscribed to the conversation that are on the gateway's feed when the question is
  asked (`ProjectBrowserGateway.feedClients`, the `feedClients` option), less those marked late. A report from any
  other client is never read. A counted page answers with its report at the newest `serving` cursor of the saved
  record, or with the reports of every document that replaced it (`reloadedFrom`) at that cursor, each a page of its
  own; a report at another cursor answers nothing. A page that reloads to install the save (a reload preparation, or
  KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) posts `reloading`, no report, so its replacement's report or the cap (`timeout`) answers; one the reload
  never unloads reports `held` after the settle window ([Render report](client-delivery.md#browser-feed-and-installation)).
- **The answer** (`renderEvidenceOf`, pure), in order: a superseded mark is `not-observed`, `superseded`; a hold, or no `serving` row, is `not-served`, with `held` when a hold was kept; another record served since is `superseded`; no counted page is `no-page`. Then `failed` when a page reported `held` (`kept-previous`) or a failure `pageFailureOf` counts among its diagnostics (none marked `preview`, an unsaved step's) and `serverCaught` (KST_SSR_RENDER_FAILED counts with a `slot`, the `Errored`'s component, unless it says `fault: "system"`; a failure Karst caused, KST_QUERY_PRODUCER_INVARIANT_BROKEN for a component whose managed read failed on a cause in `DETERMINISTIC_READ_FAULT_CODES` (KST_QUERY_HOST_AUTHORITY_FAILED), or KST_SERVER_TRANSPORT_UNAVAILABLE or KST_SERVER_OPERATION_OUTCOME_UNKNOWN with a `slot` for one whose read could not reach the server, carries `fault: "system"`; a KST_AUTHORED_CODE_FAILED, KST_UNCAUGHT_REACTIVE_ERROR or KST_SSR_RENDER_FAILED whose `causeCode` is Karst's preview lock, KST_PREVIEW_BLOCKS_DATA_ACCESS or KST_PREVIEW_BLOCKS_UPLOAD_GRANT, does not count: a preview was applied, the component's code did not fail, and its call is not retried, so the component may still show its error state; it is listed among its page's failures under the lock's code with its `component`, its cause message and `fault: "user"` (`previewLockFailureOf`), fails no page, and that page counts as showing nothing); `timeout` when a counted page did not report; `no-component` when no path counts; `shown` when the pages with no call in flight have a mounted module of every counted path, `partly-shown` for some; else `tracking-off` (a page reported no modules), `preview-lock` (a path is mounted only on pages with calls in flight or with a component the preview lock refused, at least one of them refused), `still-loading` (a path is mounted only on pages with calls in flight) or `not-shown`. `notShown` is every counted path not shown; a page's `shows` is the counted paths among its reported modules. `withServerFailures` adds the server failures recorded during the call, each `{entry, text}` with the text cleaned and cut to 240 characters as report text is: any makes it `failed` and drops `observe`, though a `not-served` answer keeps its reason and `held`. The outcome is judged before the bounds: at most 4 pages, failed ones first, then those listing only preview lock failures, 4 failures each (counted ones before the lock's), 4 server failures and 8 `notShown` paths, then 2 KiB (`RENDERED_MAX_BYTES`), cut in order: `observe.routes`, `notShown`, pages with no failure, the other pages' `shows`, failures past a page's first, server failures, then pages, so a page's last failure goes last. `outcome`, `reason`, `held` and `observe` itself are never cut; `omitted` counts what was, and a second fit adds to the first's counts.
- **The wait** (`HelmSessionSet.renderEvidence`, the child that holds the attachment; undefined with none, as for a terminal's). Its synchronous part answers when it can: no counted page or a hold adds no wait. Otherwise each change to the record evaluates again, and the last report, another record's `serving`, the request's signal or `RENDER_EVIDENCE_WAIT_MS` (2,000 ms) ends it, with the reports it saw, kept though the ring drops them. A page with no report at the cap is marked late until its next report, so a frozen tab costs one cap. `wait: false` answers at once. Authoring asks through `ServingPortsV1.renderEvidence`, tabled `awaits`, with the saved paths that have a top-level component (`acceptedComponentPaths`; all of them when that revision's facts are not at hand). `serving` and `delivery-held` reach the record before a save's reply, so the synchronous part finds them.
- **The hint** (`observe`). `HelmSessionSet.renderEvidence` adds `observe: {routes: []}` (`withObserve`) to a `partly-shown` answer, or a `not-observed` one with `not-shown` (`observeHinted`), when an app request of the turn's sender would find a document now (`AppRequests.canRun`: a sender with app use on and not `noApp`, whose client, or its tab's newest document, is a counted page; a busy tab counts). Authoring then names at most 4 routes for the `notShown` paths (`observeRoutesV1`, `render-evidence-routes.ts`) from what it already holds at the saved record, deriving nothing: each page file's own route from the accepted image's file pages (`acceptedFilePages`, only while that record is the current accepted one), then, breadth first along the `renders` and `uses` edges, the pages that use a declaration of the module, only from a projection an `application_write` derived at that record (`retainedApplicationProjectionV1`). A route with a parameter or catch-all segment, and a layout, is left out; `routes` may stay empty, as after a failed lookup. Only project writes are asked, so a program's save gets none.
- **The event log** (`PageLogState`). The record keeps the newest 200 entries no result returned yet (`PAGE_LOG_RING`, `AppLogEntryV1`) its subscribed documents reported, each with its client id and the tab that document's latest carrier named (`AppRequests.lastTabOf`); a document not subscribed is not heard but through a render report. Entries are the page events the gateway admitted ([Browser protocol](client-delivery.md#browser-protocol); `HelmSessionSet.pageEvents` hands them to the live children of the conversations the client is subscribed to), the `serverCaught` errors `pageFailureOf` counts of a render report the record keeps (none from a late one), as `page-failure` entries under the reporter's tab, else the tab of the client it replaced, since a replacement reports before its carrier opens and it subscribes, and from activity a subscribed document's `browser-diagnostic` and `browser-client-state` (`diagnosticLogEntry`, `releaseLogEntry`): a failure `pageFailureOf` counts is a `page-failure` with its code, cause, component, as `text` its cause message, else its message less the gateway's ` at <location>` suffix (a managed read's server code fault names its query there, [Client delivery: Limits](client-delivery.md#limits)), that source site as `location` and its `fault: "system"` when it carries one; a component failure whose cause is the preview lock is a `page-failure` under the lock's code with its `component`, its cause message as `text` and `fault: "user"`, the code's own, so the result's guide says to retry; any other diagnostic with a `causeMessage` or `detail` is an `error` whose text is its code, its message and that cause (`CODE: message: cause`, the cause left out when the message already contains it, at most 500 characters), since a detail alone may be only an id (an update refusal names the activation it refused), else nothing; a client state is a `release` entry (`installed`, `held` or `reloading`, with a token `reason`); either event's `preview` (an unsaved preview step's) gives its entry `preview: true`. `dropped` counts, per document, what it said it left out and its entries the ring drops, for at most 200 documents (the one counted longest ago forgotten first). `pageLogOf` reads the driven tab's entries and the sum of its documents' `dropped` (the driven client's alone when its carrier named no tab), entries from before the turn included; returning them steps `log-returned` with the driven client, which removes that tab's entries and counts and keeps every other tab's for that tab's next result. A tab's first returned log (no result yet returned a log of a client of its tab) says `since: "agent-start"`: the record lives with the child, so a restarted agent starts an empty log. `renderPageEvidenceV1(read, "pi-log", sites)` fits it in 8 KiB (`APP_LOG_MAX_BYTES`), the newest entries that fit, the older counted in `dropped`; without the project target a `page-failure` names no `component` or `location`.

### App requests

An `app_observe` or `app_act` call ([Authoring surface: Conversations](authoring-surface.md#conversations)) is a request that the browser tab which sent the running turn's message runs. `HelmSessionSet.appRequest` finds the conversation by the call's attachment (none: `app-detached`) and hands the call to one registry for the whole service (`AppRequests`, `app-requests.ts`: pure state whose every step takes the time and returns actions to publish and calls to answer; `driveAppRequests` runs it on one timer). A tab is a tab id (`karst.tab-id.v1`), a document a gateway client id. The registry reads the gateway's carrier record (`DocumentCarrierTable`, [Browser protocol](client-delivery.md#browser-protocol)) for a document's tab, the order documents first connected in, and a tab's newest connected document; Helm is told a carrier opened or ended (`ProjectHelmPort.carrierOpened(clientId)`, `carrierEnded(clientId)`) only for a document that reached it through a gated conversation request, and reads the record for the rest, so it knows the tab of a document whose carrier opened before it reached Helm.

- **The turn's sender** (`AppSenderV1`). Each message command (`prompt`, `steer`, `follow_up`, `send`) hands its child its client id, the tab its carrier named and its `appUse`/`noApp`. A `prompt` that starts a turn makes that the turn's sender, as does a `steer` or `follow_up` that finds no Pi turn; a generation run's prompt leaves none. A message that joins a running turn keeps the turn's sender, also from another tab: from the sender's own client it sets the turn's `appUse` to what it carries, from another client it can only turn it off. A host-queued send stores its sender with the durable entry and a replayed entry restores it; a prompt held on a continuation's offer keeps its own; a continuation round takes the settled turn's, as does a re-run of its request (a person's Retry or Continue, which carries no sender, and a Karst key's re-run): the session keeps the sender of the turn that last settled or that Pi's exit ended (`settledSender`). The turn's settle and Pi's exit clear it.
- **Opening.** A conversation runs one request at a time: Pi runs one assistant message's tool calls in parallel, so a call made while one is open waits behind it, in order. Otherwise, in order: no sender is `app-detached`; `appUse: false` is `app-use-off`; `noApp` (the standalone panel) or no target is `app-detached`; a target or tab running another conversation's request is `tab-busy`. The target is the sender's client while it is a counted page of the conversation (subscribed and on the gateway's feed, as [Render evidence](#render-evidence) counts), else its tab's newest document when that is one, else the sender's client while its carrier is down (ended and not forgotten by the gateway): the request opens there and waits 10 s from the call for it as under Document replaced, where a document of the tab first connected after that carrier ended is its successor. The deadline is 60 s (`APP_REQUEST_DEADLINE_MS`), plus 6 s a step for an act.
- **The request is chat state.** `HelmState.appRequests` holds the open requests (`HelmAppRequestV1 {requestId, clientId, kind, intent, route?, cursor?, token?, steps?, rowsWritten?, recordedSteps?}`, `intent` as the host kept it, also on a request retargeted to the tab's next document): `app-request-opened` adds one or replaces the one with its id (a new target), `app-request-closed {requestId, reason, steps?}` removes it, and every subscriber receives both. `cursor` is the newest `serving` cursor of the conversation's render-evidence record, absent with none (a turn with no save). An observe may carry `route`; an act carries its `steps` (1..20) and `token`, present when the call names a `snapshotId`: the document's token of that kept observation, else `APP_UNKNOWN_OBSERVATION_TOKEN`, which no document mints, and in a replay `recordedSteps`, the recorded call's step results (the call's `_meta` `io.karst/replay-step-outcomes`, [Authoring surface](authoring-surface.md)). The target answers with four commands, handled before the program claim and never reaching Pi: `app_started {requestId, from, visibility}` first, whose first `from` (a site path) is the request's; `app_step {requestId, index, steps}` before each step of an act, `steps` being the outcomes of the `index` steps before it, not published; `app_result {requestId, visibility, steps?}` with `{token, release, pageContext, interrupted?, settled?, pending?}` (the snapshot under the one member with the large body limit, the only command snapshot that may name targets) or `unavailable`, a token the host words (`no-app`, `no-page-port`, `page-error`; `APP_UNAVAILABLE_V1`); and `app_stop {requestId}`. Decoders are exact. A command for no open request, from another client than the target, or an `app_step` or result before `app_started`, refuses KST_HELM_COMMAND_REFUSED `context-stale`, as does an `app_step` for a request that is not an act (a successor observes), for an index past the list, or with other than `index` outcomes.
- **Closing.** A request ends on its result (`completed`; `document-replaced` once retargeted; `interrupted-by-user` when an act's capture says `interrupted`, taken only for an act, which also answers the conversation's waiting calls KST_APP_OBSERVATION_UNAVAILABLE `interrupted-by-user` before any opens), an `unavailable` result (`app-detached` with its reason), the frame's Stop (`stopped-by-user`, which also answers the conversation's waiting calls), the call's signal (`cancelled`: Pi's abort, the composer's Stop), its deadline (`app-timeout`), its document leaving without a successor (`app-detached`), or the service closing (`cancelled`). The next waiting call then opens. An act's own result carries the steps its document sent, an `unavailable` one included (a document that failed after steps answers `page-error` with them); a `document-replaced` result and a refusal the host ends it with carry what the document last said in `app_step`: the outcomes before the step it started, and that step's index as `stepRunning`.
- **Receipt.** A result's snapshot is received before the request closes, as a message's is (`receiveObservation`: every row's and target's basis judged, [Classifier: Page context](classifier.md#page-context)), and rendered for Pi, targets first, under a new `page_` snapshot id (its notices in the page result, among them a KST_ERROR_BOUNDARY_CAUGHT for each error an app's own error boundary shows its fallback for); a refused receipt answers `app-detached` with its message, and a conversation with no child (its agent stopped) answers `app-detached` and keeps nothing. Every sentence of a refusal is the host's (`app-request-result.ts`). The child keeps its newest 4 observations (`APP_OBSERVATIONS_KEPT`: the snapshot id, the document's token, its client id) in memory only. A result for a request that closed meanwhile refuses `context-stale` and is kept nowhere.
- **The log on results** (`HelmSession.withAppLog`). A result, an observation or a refusal other than `tab-busy`, returns the event log of the turn sender's tab ([Render evidence](#render-evidence)) only when it holds an entry or a dropped count; an empty read is not returned and leaves the log as it was, its `since` marker included. A sender with app use off or `noApp`, no sender, a closed child, and a cancelled call (its result reaches no model) take nothing, so the log keeps its entries for the next result. With the project target (the grant holds `read_server_failures`) authoring adds `serverFailures` to any result: the failure ring's rows recorded during the call, each `{entry, text}` cut at 240 characters (`withAppServerFailuresV1`; a crash of a server function a managed read called is also the page's `page-failure` entry, which names the query and holds none of the row's text), fitted with the entries in 8 KiB: the rows take half of it, or what the entries leave when that is more, cut from the end; the entries the rest, newest first; `dropped` counts every cut row and entry.
- **Document replaced.** A carrier that ends is not a document that ends: the target's carrier ending starts a 10 s wait (`APP_REPLACEMENT_WAIT_MS`), and the same client opening a carrier again continues the request. A document of the same tab whose carrier opens during the wait takes the request over once it is a counted page: the request opens again for it as an `observe` where it is (no `route`) with a new deadline, and its result answers `document-replaced` with the first `from`. A document of the tab that was already connected (a duplicated tab) is not followed. Otherwise the wait ends `app-detached`, saying a hidden tab (its latest `app_started` said `hidden`) may not have loaded the chat in time. A client the gateway releases counts as a carrier that ended; with no tab id nothing is followed.
- **The executor** (`createAppExecutor`, `chat/src/app-executor.ts`), one per page channel and owned by no chat view, runs each open request naming its document once per request id: tell the page port the request runs (`acting`, until it ends: its server calls are the agent's, and the preview follower opens no page, so no save's release moves the page while the request waits for it), show the frame, send `app_started` and wait for its answer (a refusal ends the run), open `route` through the page port when it differs from the address (a document navigation leaves the rest to the successor), wait for `cursor` at most 2 s (`installed`: `current`; `held`: `held`; the bound: `behind`; no cursor: `current` at once), and a document that holds a release (`PagePort.held()`) answers `held` whatever the request names, with no cursor at once, unless the release asked for installs before it captures (the request's cursor, or with none named, a release other than the one it held at): then `current`; a release stopped on a patch reports `held` and installs nothing, so it stays `held`, run an act's steps (below), revalidate the page's queries when the request carries `rowsWritten` (the conversation called a data tool since its previous app call, so the rows reach the page without waiting for their live refresh), wait at most 5 s until the port is idle (a live read counts until its binding is ready), no route attempt is open, the mount is not fenced (a held document is not waited for) and a router navigation has changed the address (when the bound runs out, the capture carries `settled: false` and what was `pending`: `calls`, `route`, `fenced`), then capture automatically with no picks and with targets, wait until the host has the page events recorded so far (`eventsReported`, at most 1 s, `APP_EVENTS_WAIT_MS`; at once when nothing is queued), so the request's own route change and errors are in this result's log, mint a token, keep the capture's handle map under it (replacing the previous one; `target(token, t)` reads it) and send `app_result` with `visibility`. A request that leaves the state ends its run, and its frame lingers as above. With no page port it answers `unavailable: "no-page-port"`, for a page with no running app `no-app` (an act checks the mount before its steps), and for a failed capture or run `page-error`, with the outcomes of the steps that ran. A command that failed in transport (no decodable answer) is posted once more, so a lost post does not hold the tab busy until the deadline. The executor also turns the page port's event reporting on (`reportEvents(true)`) at the first state a subscribed conversation delivers, and off once the document's chat holds no subscription.
- **The act run** (`act` and `step` in `app-executor.ts`, the page driver `createPageDriver` in `client-runtime/src/page-driver.ts`). A list whose `token` is not the document's latest observation's, or with a `t` step and no token, runs nothing: step 0 refuses `target-stale`, its detail saying no step ran, and the capture follows. Otherwise it waits up to 5 s for the app to settle (a fence to lift), then for each step in order: stops before it once the person interrupted (below), sends `app_step` and waits for its answer (a refusal ends the run), runs the step, and stops after the first step that does not end `ok`; a step `recordedSteps` records with another outcome is not run but answered with that result and `replayed: true` (after its `app_step`, or in place of step 0's `target-stale`). A step resolves its handle in the observation's handle map (none: `step-invalid`); while the mount is fenced every step but `navigate` refuses `target-disabled` with a detail saying the app is fenced; a connected target whose name (`pageTargetName`, [Classifier: Page context](classifier.md#page-context)) is no longer the observation's refuses `target-stale` (but see the value-trigger exception below); then the driver's checks short of the click point run (the element connected and rendered, enabled unless the step is `hover` or `scroll`, fitting the step, not a link or a form submit leaving the origin) before anything moves, so a refused step neither scrolls nor highlights. A step that may run has its target scrolled into view, the frame's cursor moved to it with the step's label and the target marked, and runs 300 ms later (`APP_STEP_HIGHLIGHT_MS`); a step with no target (`navigate`, `back`, `forward`, `press` without a target) leaves the cursor where it is, changes only its tooltip (nothing shows before the run's first targeted step), and runs with no pause. A step then runs; one the driver refuses `target-stale` (gone, so nothing was dispatched) that names its target by name takes the one target of that name and role found again at once, checked, pointed at with no highlight wait and run, up to three lookups in all (`APP_STEP_STALE_LOOKUPS`), and refuses `target-stale` once every one is gone or a lookup finds none or several.
  A `click`, `check` or `hover` whose point lies on another element refuses `target-covered`, its `detail` naming that element by tag, id, up to three classes, role and text (`aria-label` or text, 160 characters); nothing outside the app (`inPageCaptureExcludedRoot`; Helm, chats, the agent frame and the page's notice) covers. The driver then waits for the app (`settlePage`: the port idle, no route attempt open, a router navigation arrived, the mount not fenced, and no app mutation for 100 ms, that wait capped at 500 ms once the rest holds, 5 s in all); a timed-out wait leaves the step `ok` with `settled: false` and `pending` (`calls`, `route`, `fenced`, `mutations`), and the list goes on. Focus that was outside the app before a step (a composer) is put back after the step and again after its settle, unless the person's own input moved it or the step left it in an open listbox, menu or expanded combobox of the app, which would close on blur. A `navigate` step opens its route through the page port; a document navigation leaves the rest to the successor. Steps act at once on real data; nothing asks first.
  - **An open overlay covers.** A `click`, `check` or `hover` step by handle whose point lies inside an app's open catalog overlay (`data-catalog-overlay` on the Dialog's, AlertDialog's, Sheet's and Drawer's, not closing, not in an excluded root) that comes after the target in the document and holds neither the target nor its content (the overlay's `dialog` or `alertdialog`, or for a Sheet or Drawer its next sibling) refuses `target-covered` naming that content, whatever lies at the point: a run's clear overlay takes no pointer, and a non-modal one (`modal={false}`) hides nothing, so the point alone would not refuse. A target the dialog opened later (a select's list portalled after it) is reached. A step that names a target behind a modal one refuses `target-not-found`: the modal's `aria-hidden` on the page keeps it out of the walk (Name targets below).
  - **Name targets** (`findPageTargetsV1`, [Classifier: Page context](classifier.md#page-context)). A step that names its target by `name` (and `role`) resolves it when it runs, from the page as it is then, so it may name what an earlier step of the list opened; on a fenced mount it refuses `target-disabled` before it looks. No match refuses `target-not-found`, the `detail` ending with where to take a name from; several refuse `target-ambiguous` without running any, the `detail` listing each match as the result's own observation's target row begins (handle, role, input type, name), so each listed handle names a matched element in that capture; a list too long for the detail's 500 characters is cut, rows first, never its closing sentence. A list ends before a name step when the step before it read `settled: false`, as its page may not have arrived; that step's `detail` says the next step did not run (`APP_STEP_UNSETTLED_NAME_DETAIL`). For the same reason a first name step refuses `target-disabled` without running when a route attempt was still open after the act's opening wait (`APP_STEP_UNSETTLED_FIRST_NAME_DETAIL`); a call still in flight then does not refuse it, as it changes what a page shows, not which page it is. **Reaction** (`PageDriver.takeReaction`, `client-runtime/src/page-driver.ts`). Right before a step runs (after a targeted step's 300 ms pause), the document asks whether the app is at rest (`pageAtRest`: no call in flight, no route attempt open); when it is, a `click`, `press`, `submit` or `fill` step is watched until its settle ends, and one that showed no app mutation, server call, route change, changed field value or `toggle` event (a popover opening) adds `reactionSeen: false`. A `fill` focuses its target anew (blurred first if focused, so a date segment starts a new entry), selects its text, and dispatches a cancelable `beforeinput` (`insertText` with the whole text; `deleteContentBackward` for empty text); unless the app cancels it, the driver writes the text and dispatches `input` (and `change` on a field), a reaction. An app that cancels it makes the edit itself (a date segment parses the digits, an input mask formats them), so the driver writes nothing, and a fill the app did not take (letters in a date segment) reads `reactionSeen: false`. A live announcer, a child of the body with `data-live-announcer` that no portal placed (Kobalte prepends one by hand; Solid's `Portal` tags each node it inserts with `_$host`), is no app mutation, for this watch or the settle wait; such an element in the mount or a portal is the app's. A seen reaction, an app not at rest, another kind, or a click whose whole effect may be focus adds nothing; the list goes on either way. A `back` or `forward` step's settle also waits for the window's `popstate`, so the move has arrived (with no history entry to move to it reads `settled: false` with `route`); that wait counts as a reaction, so a history move carries no `reactionSeen`.
  - **Value-trigger exception to `target-stale`** (`pageTargetNameKept`). A changed name does not refuse when the element is a value trigger (`aria-haspopup="listbox"` or role `combobox`; another `aria-haspopup`, a row's actions menu button among them, is none) named through `aria-labelledby` with at least one part from outside it, every outside reference resolves to text, and only parts inside it changed (`pageTargetNameKept`: a select trigger's shown value). The outside parts and the element's own text or `aria-label`, when it names itself, must match; any name change on any other element refuses, such as "Show more" becoming "Show less", or a row button or row actions menu button of a list kept by position showing another row's item. **Step label** (`appStepLabel`). Names the step and the target's name in the observation, a name or option cut at 40 characters and a route at 80: `Clicking "Save"`, `Typing in "Email"` (never the typed text), `Choosing "Weekly" in "Frequency"`, `Pressing Enter` (`Space` for a space), `Opening /settings`, `Going back`.
- **Hover.** A `hover` step dispatches `pointerover`, `mouseover`, `pointerenter` and `mouseenter` (on the target and each ancestor) and `pointermove`, and sets `data-karst-hover` on the target and its ancestors. At every `hover` step a pass extends each readable style rule whose selector uses the `:hover` pseudo-class (linked, inline, imported and adopted sheets; nested, `@media` and `@layer` rules; not `\:hover` in an escaped class name or a string) with the same selector on `[data-karst-hover]`, in place in its selector list: same specificity, same place in the cascade. A selector that already names the attribute is skipped, and a list the browser cannot parse is left as it was. Shadow roots are not entered: their sheets get no hover selector, and a target inside one refuses `target-covered` naming the host. The attribute and the pointer leave (`pointerout`, `pointerleave`, `mouseout`, `mouseleave`) when the next step runs, before a `navigate`, and when the run ends; the last step's hover lasts into the capture.
- **Interruption.** The run's driver listens for `pointerdown`, `keydown` and `beforeinput` on the window in the capture phase. A trusted one aimed at the app (the mount and body-level portals outside it, minus the excluded roots, so typing in an app-mounted chat or in Helm does not count), or a `pointerdown` on `<html>` while an app's open catalog overlay is present (the person's press on the page behind a modal, which the modal's body pointer block leaves on no element), that acts (`isPageActInterruption`) ends the run before its next step, or after its last, and the capture carries `interrupted: true`; the host ends the request `interrupted-by-user` (Closing above). A press acts on a target or inside one (`insidePageTarget`: the target rules of [Classifier: Page context](classifier.md#page-context), without the walk's exclusions), not on empty space or text; a `beforeinput`, the browser editing a field or editable content (typing, IME, paste, cut, undo), acts; a key acts only as Enter or Space on a target, with or without a modifier (Ctrl or Meta with Enter submits). Other edit paths that fire no `beforeinput` (a mouse-picked autofill, a date input's segments, a letter jumping a focused select, an app's own shortcut outside a field) do not interrupt either. Modifier keys, Tab, Escape, arrows, pointer movement and scrolling do not, so a value an arrow changes (a radio group, a range, a closed select) does not interrupt. While an element picker runs (its hover overlay, `ELEMENT_PICKER_RUNNING`, is present) it blocks presses, which then neither act nor count below; keys and edits reach the app and are judged as above. Any other trusted input in the app since the previous settle, acting or not, keeps that settle's focus restoration from moving the person's focus.

### Automatic continuation

When a turn of the project role ends with work it said it would do still open, with an answer that says the request is
not done, with `/` still the starter's placeholder page after its saves added pages, or because an argument guard
stopped one of its calls, the service starts an automatic turn that asks the agent to go on (`plan-continuation.ts`
decides, with English patterns only; `settleContinuation` in `helm-session.ts` acts).

- Only Helm and application chats have it; program chats and generation runs never continue.
- At `agent_settled`, after `afterSettle`, a turn continues only if no host send, Pi steer or follow-up waits; no turn
  is active; no question, approval row or dialog is open; and either it ended `aborted` with Pi's settle `aborted`, no
  `cancel`, `stop` or `abort` came since it started, and its run holds a guard record (below), or it `finished`, was not
  stopped, its last assistant message stopped `stop`, and the last line of its answer neither asks the person a question
  (other than whether to continue the same work) nor says it waits for them (`readContinuationTurn`).
- A `stopped-call` continuation runs, before any other kind and at most once per person's message,
  when the run's last `karst-source-generation-diagnostic` record ([Pi
  bridge](authoring-surface.md#bash)) carries KST_TOOL_ARGUMENT_WHITESPACE_STALL or
  KST_TOOL_ARGUMENT_REPEATED_TOKEN (`guardStop`); after one, a second stop ends the chain.
- A `home-page` continuation runs, before any other kind but `stopped-call` and at most once per person's message, when
  the run's saved project results leave `/` as the starter's placeholder page: the latest one carrying
  [KST_HOME_PAGE_STILL_PLACEHOLDER](diagnostics.md#home-page-still-the-starters-placeholder) was followed by no other
  project save, or only by saves that name the files they wrote (`paths`, an NF batch's `modules`) and none of them the
  note's `/` file (a note whose `repair.params` do not decode keeps no file, so any later save clears it). The service
  reads this from the run's tool results alone (`homeAfter`), never from the project. Its note quotes that diagnostic's
  message, which prints the moves. When the person's messages in the conversation name a page's URL as a whole path ("a
  page at /volunteers" names `/volunteers`; `/volunteers/new` does not), the note renders that message again from its
  `repair.params` without that page's move, saying the request names it (`homePlaceholderMessageV1`): a moved page's old
  URL stops serving. When they contain no page path at all (a `/` that no letter, digit, `_`, `.`, `:`, `/` or `-`
  precedes, followed by a letter or digit, a closing mark, punctuation or the end: "/volunteers" and "the home page (/)"
  count, "and/or", "24/7" and a URL do not), it renders the message naming the page to move: the list page of the
  records the request names first. When the conversation's working draft holds the note's `/` file, the note quotes no
  message: it lists the draft's files and says to fix what the last drafted result names and save the draft, keeping it
  rather than writing that file again or calling `discard_draft` (`pendingDraft`: the `paths` and `modules` of each
  `drafted` project result, in every message, since the last result whose `draft.dirty` is false).
- A `plan` continuation runs when the plan the turn's own `update_plan` calls set last (or the chain's plan, for a
  continuation that set none) still has a `pending` or `in_progress` task that was not already open, unchanged, before
  the request. A `next-step` continuation runs when there is no open plan and either the answer's last line only asks
  whether to go on, at any length ("Want me to keep going?"), or the closing sentence of an answer of at most 500
  characters names a step the agent takes now ("Let me add the filter row."). The closing sentence is the last clause,
  split at sentence ends, `;`, `:`, dashes and line breaks, after a trailing "Nothing needed from you". A sentence that
  defers the step, asks the person for something, or announces a destructive or outward action (deploy, publish, delete,
  migrate) does not count.
- An `unfinished` continuation runs when there is no open plan, the answer's last line does not only ask whether to go
  on, and a sentence of the answer, at any length, says part of the request is not done (then a step its closing
  sentence names does not make it `next-step`): the requested change, fix, feature, task, work, "it" or any one-word
  noun after "requested" other than records ("the requested listing", not "the requested data") is not complete,
  finished or done, or is or remains incomplete or unfinished; "I couldn't" (or "wasn't able to", "failed to" and their
  kin, not "I can't") add, build, change, complete, finish, fix, make or a like verb; "I haven't" with such a
  participle, not followed by records ("any", "rows", "data"), in a sentence that says "yet"; or "I gave up". A sentence
  does not count when it or the next one defers the work until the person acts or until later, or offers it ("if you
  want"), or when it reports a way around it ("instead", "so I wrote …").
- At most 3 continuations per person's message, at most 2 of them `next-step` and 2 `unfinished`; an
  `unfinished` continuation that saved no revision made no progress and ends the chain, unless a
  guard stopped it. A plan continuation that saved no revision (no edit row of its turns has status
  `saved`) and whose open tasks are the same set, by text and status and in any order, as before,
  made no progress and ends the chain; after a continuation of another kind the open tasks continue
  as a plan continuation. A continuation supersedes the settled turn's next-step ideas call.
- On arrival, before any wait, `prompt`, `steer`, `follow_up`, `send`, `cancel`, `stop`, `abort`, `navigate_tree`,
  `classifier_answer`, `compact` and `confirm_operation` end the chain, so a steer restarts the count, and overtake a
  continuation whose command has not yet been offered to Pi; so do `applyConfiguration`, `endTurns` and the child's
  exit. In a Helm-owned chat a typed or button answer to the agent's open question does neither; whether a message
  answered it is decided per message, so a concurrent message from another tab still counts as the person's.
- A continuation is a `prompt` admitted internally (`startRound`): it passes configuration, policy, the writer hold and
  egress checks and skips the classifier route. It never restarts Pi: when the chat's instructions or policy changed
  since Pi launched, its admission refuses it, logged as `policy-changed`, and the person's next turn restarts Pi under
  the change. It sends `/karst-continuation {token, content, details}`; the extension sends a `karst-continuation`
  custom message with `triggerTurn: true` and acknowledges `karst-continuation/1:`.
- The replay's conversation (its last assistant message is on `karst-replay`/`replay`) decides no continuation: at each
  settle the service asks the served replay (`ProjectReplay.continuation`) whether the next scenario turn is a
  continuation. The replay hands out that turn's recorded note and `details` when its last placed request in that
  conversation served the turn's last message whole and the turn settled `finished`, not stopped, or an argument guard
  aborted it (as above, the request aborted by the guard), the recorded continuation being `stopped-call` exactly then,
  and, for either settle, the service refuses no continuation now; the service then sends them as the round's `content`
  and `details`, the turn record numbering it by its place in the recorded chain. When the next turn is a continuation
  and any of these fails, the replay stops, logging why (a divergence before the service's refusal reason, such as "a
  message waits"), and the decision is `none`; otherwise it is `none`. A handed-out round that does not start (details
  that do not decode, a refused or failed round, the child's end) stops the replay, logging why.
- A person's `prompt` sent after a continuation's command and before its `agent_start` is held on
  its offer: at `agent_start` it is sent as `steer`, and if the continuation never starts, as the
  `prompt` it was, before any queued send. A `cancel`, `stop` or `abort` meanwhile refuses it
  KST_SEND_CANCELLED. A `prompt` reaching a started continuation before it settles is sent as `steer` at once.
- A continuation's start fails on a refused prompt (an id-less failure, which fails every waiting command, leaves the
  decision to the acknowledgement or its absence within the response timeout), an error acknowledgement (logged as
  `start-failed`, as is Pi's exit while it waits for one) or an `extension_error` with event `send_message` (from any
  extension, while it waits to start). The offer retires, the writer frees, a held prompt runs, the chain ends and a
  `plan-continuation` note logs the error; one overtaken before its offer reaches Pi ends silently. A Pi that
  acknowledged it but neither starts it nor reports an error within the response timeout (60 s) is ended as
  unresponsive, as an unanswered command is.
- Each settle's handler publishes the decision before any later Pi event (`settleContinuation`): action `continuation`,
  `outcome` `none` or `starting` with the record's `details`. A `starting` ends in the round's `agent_start`, the
  child's `ended`, or `not-started` with the start error (none when overtaken: a person's command, a `cancel`, a restart
  or shutdown). It changes no state, so a snapshot omits it. Program chats publish none.
- The note the agent reads names the open tasks (a `home-page` note: the placeholder diagnostic's
  message; an `unfinished` note: that the last answer said the request is not finished, to finish it
  or name exactly what blocks it; a `stopped-call` note: that Karst stopped its last tool call
  before it ran, and the guard's message) and opens "Automatic continuation; the person did not write this message.", says that it
  approves no risky action, and that the agent should end its turn in one line if it must wait.

### History, AI, Settings, Structure, Programs

- Undo and Redo, in Chat's conversation bar after the picker and Versions, restore the previous and next state under
  operation ids `undo:` and `redo:` (history's origins `undo` and `redo`, which the stack reads) and plan against their
  click's latest (`expectedLatest`, [Accepted history](accepted-history.md#restore-and-historical-mode)); a second click
  plans again. Every restore, History's (Restore as latest, Restore this view, Restore return point), Undo's or Redo's
  and Rewind's or Fork's, runs through one runner (`history-restore.ts`: send, ask on `confirmation-required`, resend
  with the answer, settle `accepted`, `unchanged`, `refused` or `cancelled`) and asks in one dialog
  (`history-restore-confirm.tsx`): History's first reviews the target and checks it (Check and restore); when the server
  asks, the dialog shows its reasons and the rename or misfit questions, and is confirmed the row hold card's way:
  holding Continue (Continue this restore), or a click and the second step's Confirm; the dialog stays open, its action
  loading and Cancel waiting, until the continued restore answers. A settled History change reports as a toast (a view,
  a restore and its warnings, a saved edit); an Undo or Redo refusal or unknown outcome is an error toast, its warnings
  a warning toast, and its success is silent. History's own errors, an unknown outcome's Retry and an unreadable saved
  request stay inline. Deleting a milestone asks first and says its revisions stay; no milestone undelete exists.
- History names a revision `#N`, its sequence, and rows, the view bar and Status add its hash, `shortRevisionId` at the
  status's `shortLength`, at least 7. A hash's `title` is the full revision id; a click copies it without opening the
  row. A row's meta, `#7 · a49aeaf · 13:12 · agent · Onboarding`, adds the time accepted (`revisionTime`: time of day if
  today in the browser's time zone, else the date; in full in `title`), origin and milestone. Status
  (`history-status.ts`) heads with `Latest · #N`, `Viewing #N · authoring paused` or `Start held: <reason>`, then rows
  Latest, Showing and Running; Running splits into Server and This browser only when the active application, the served
  pages and this browser's build are not one revision, and This browser says reload pending only behind the served
  pages. This browser runs the served or active revision with its build, else the last seen with it. Record ids, build
  versions, generations and annotation versions are only in Copy details' JSON (Status, a revision's detail;
  `history-details.ts`).
- AI shows, in order, Agent (Model: the default model and its thinking level, while an agent
  provider is signed in, else "Sign in below to choose one."; Suggest next steps; Name chats), Classifier (Model, Add project context, which is the
  helpers setting, and Spell check, while a classifier provider is signed in or `classifier.json` is
  unreadable), Routing (Who answers prompts: the project route) and the provider sign-ins, each row
  with its name, its kinds as small badges after it (Agent, Classifier; `ProviderKindBadges`), and its status below ("Signed in"); the Connect tab leaves the status out. The provider list holds the preferred
  providers, every signed-in or environment provider and the one whose sign-in runs; Add provider
  opens the rest, each named with the same badges, and a pick joins the list for that mount. The provider whose sign-in runs or failed leaves its
  list, which splits around it (`ProviderList`), as a raised card: its name and badges with the step's progress and "2 of 3" (`signInStep`, `providers-model.ts`: the subscription warning, Pi's method select where it asks one (OpenAI Codex; Claude Pro/Max outside karstbox, whose service answers it), then the sign-in; an API key is one step), the step's title and line, its body (`signInPhase`), and a footer band with the status at its start and Cancel and the step's button at its end. The bodies: the warning; a "Sign-in method" select (`loginMethodOptions`: "Enter a code on another device" and "Paste a code" first, the first chosen, then Pi's label for another method, "Sign in in this browser" last) whose Continue sends the chosen id; Open sign-in page and a plain paste field labelled with the prompt; a device code shown large with Copy, its button Copy code and open, which copies it too; a plain text API key field the sign-in card's full width, so a whole key shows, with Save, which after a refusal shows the error under a fresh field whose Save, given a key and no running command, starts a new attempt that answers its first key prompt with that key, once; a failure, with Close and Sign in again, titled Sign-in did not finish, or Sign-in may have finished when its outcome is unknown (the service's `unknown`, lost login events, an unconfirmed answer); an API key's reads The key was not saved or The key may have been saved, with Try again. A page that finishes by itself shows Open sign-in page until it opens, then waits, with a quiet Open sign-in page beside Cancel. Each step scrolls the card into view, 48 px clear of a scroller's top fade (from its top when it is taller than the scroller, unless that hides its focused field), and its field takes the focus without scrolling; the method select keeps its choice per prompt. Escape cancels the sign-in or closes the warning, failure or refusal before it closes the panel. An OAuth attempt's first link without a device code opens itself in a new tab (`noopener,noreferrer`) while the page still holds the user's activation (`navigator.userActivation.isActive`; `signInPageOpens`), after the OpenRouter rewrite (`openRouterSignInUrl`: its authorize page behind its sign-in page, since a signed-out visitor to `/auth` lands on sign-up, and in karstbox returning to the return page) and `safeUrl`; without one nothing opens and the button is the way. A finished sign-in's row reads Signed in or API key saved. A subscription sign-in (`SUBSCRIPTIONS` in
  `providers-model.ts`: Claude Pro/Max, ChatGPT, ChatGPT Plus/Pro, GitHub Copilot, Kimi Code,
  Muse, SuperGrok or X Premium; not OpenRouter's, which fetches an API key) is labelled Use subscription and first
  shows a warning: that using the subscription outside its company's apps
  may break its terms and, in the browser runtime, that its requests go through a network relay,
  encrypted end to end, which sees the service reached and the data volume but not prompts or
  tokens. The sign-in starts only on Continue. In the browser runtime the API key field of a
  provider whose requests take the relay (`RELAYED_KEYS`: the classifier gateways) says that the key
  and its requests go through a network relay, encrypted end to end. Every control saves on change (`providers-model.ts` builds each body): the
  routing row is a pill like the model rows, listing the three routes with their descriptions and
  showing the route in effect (the saved one, else `agent`) with no separate Default; choosing
  `agent` sends `save-route` with `null`, which clears the project route, and another route saves
  it. A classifier pick or a switch sends `save-classifier` with only that field changed from the
  saved settings. While a save runs a switch or the routing pill shows the value it sends and no
  second command starts; only once the save has run 300 ms do the other controls show disabled and
  the saving pill `loading`, so a quick save does not flash the tab. A save adds no notice (its
  control shows it); Apply shows "Applied.". A failure shows in the tab's error callout. A save sets
  project defaults for future launches; Apply names one conversation. The model rows are pills that
  open the model picker's popover body (`ModelList`, `model-picker.tsx`) over signed-in providers'
  models. Choosing a default model or level saves it at once, a new model at the level the composer
  would hold it at (`startingThinkingLevel`); a project Pi setting that overrides the default model
  or thinking disables the row. A snapshot with `auth` (auth enabled) adds two sections at the top:
  - Auth shows the snapshot's statement lines and which collections have no access rule, so are open
    to every caller, with how many declare one, or that they could not be read. Its Sign out posts
    `/__karst/auth/sign-out`: a 200 reloads the document; anything else shows the reason.
  - Accounts is the admin's panel. It reads `status` once the snapshot says auth is enabled, and again when the panel
    comes back into view, which keeps a link on screen. Nothing shows until a read succeeds, so an author's 403
    KST_ROLE_REQUIRED or a signed-out 401 KST_SIGN_IN_REQUIRED leaves the section absent with no error and no retry; any
    other first read, a store fault (503 KST_ACCOUNT_STORE_UNAVAILABLE) or no answer included, shows as an error with
    Retry, never an empty list. The channel (`accounts-channel.ts`) reads the HTTP status first: 404 is unavailable, 200
    must be a status, and any other status must be a refusal, in the route's envelope or as the gate's flat coded body;
    anything else is unknown.
  - Accounts lists accounts (email, name, role, whether any session is live) with a role selector, a box per role
    `auth.roles` lists and Revoke sessions, and invites (role, optional email, standing, expiry) with Revoke, and
    creates an invite from an optional email and a role. Every accepted reply carries the new state and replaces the
    old; a refusal (KST_LAST_ADMIN_REMOVAL, KST_HISTORY_REQUEST_INVALID, KST_ACCOUNT_STORE_UNAVAILABLE) keeps the old
    state and shows its code and message. A created invite's link, resolved against the page origin, shows once with
    Copy, held only in memory until the next reply or Done. The email field says that, unless mail is set up, an address
    proves nothing (the status reply does not say whether mail is on). The section closes for good on a reply that shows
    the caller below admin, leaving nothing on screen, and on KST_ROLE_REQUIRED, KST_SIGN_IN_REQUIRED or a reply that
    shows the caller has no live session, leaving one line that says why (`accounts-model.ts`). The caller's row warns
    that lowering its role or revoking its sessions ends its access.
- Settings shows, in order, the Restart banner, the Project, Appearance, Studio, Secrets, Packages and Configuration
  sections and, in the browser runtime, Privacy. Each section folds under its title's caret; Secrets, Packages,
  Configuration and Privacy start folded. The sections mount on the tab's first show and stay mounted; Configuration,
  Secrets and Packages each read their status as they mount, so a hidden tab sends none of them. Each show of the tab
  rereads Download app availability and Deploy's status. Every confirmation is one dialog (`settings-confirm.tsx`),
  Cancel and the action; while the action runs, Cancel, Escape and the overlay do nothing. Every outcome line is a
  `SettingsNote` (`settings-note.ts`, shown by `NoteText`): text, then each diagnostic's message and its code, muted.
  - Restart banner (`restart-banner.ts`): one line while configuration rows wait for a restart or a secrets save needs
    one or was not applied, until a new Helm document loads; its Restart shows with project actions. Settings and
    Quick settings share one copy per document of the Project actions, Deploy and what waits for a restart
    (`useProjectControls`), so each report and deploy outcome toasts once; a confirmation shows in the one last pressed
    or focused while it is open, else the one opened last.
  - App Appearance (`appearance-panel.tsx`): one card, each control a pill like the AI tab's model rows. Theme (Default
    or a catalog theme) is saved to the project through the gate (below). The Dark mode row holds two labelled pills:
    Default (System, Light, Dark), saved to the project the same way, and Active, applied at once in this browser, which
    shows this browser's choice, else the project default, and sets it through `setColorModeChoice` ([Styling: App color
    mode](styling.md#app-color-mode)); Project default clears the choice. Quick settings shows the same section
    (`AppearanceSection`).
  - Studio (`StudioSection`, after App Appearance): one card saved in this browser and applied at once. The Appearance
    row's Theme and Dark mode pills set Helm's own appearance, which the browser runtime's launcher also shows. Dock
    ([Dock](#dock); on unless `localStorage` `karst.helm.dock` is `false`) applies through `karst:helm-dock`, in other
    tabs at next load. Dock chat (Horizontal, or Standard while `karst.helm.dock.chat-layout` is `vertical`) sets
    the open dock's Chat sheet the same way.
  - Project: two cards. Copies: Download Solid app (the export), Deploy Solid app and, in the browser runtime, Download full
    backup. Lifecycle: Restart, Starter (browser runtime), Replays (karstbox, while the page lists replays; not in Quick settings) and Reset, whose description names the current starter:
    the page's recorded starter in the browser runtime, the status route's `starter` locally (read with Download app's
    availability). A busy refusal (KST_AGENT_RUNS_ACTIVE) or a running Pi
    turn turns the dialog that asked, or a new one, into one that ends the turn and resends with `endRuns`. Download Solid
    app is a split button: its main part, Download, exports the default mode; the chevron lists SQLite and Postgres, the default
    marked, a refused mode disabled with its refusal. When no mode can
    run, both parts take a not-allowed pointer and hovering them opens a card (`DisabledReason`) saying why: each diagnostic's code in a badge, then its message. The page bridge
    takes these only from the frame it shows while the service runs. Every action, Deploy included, stays disabled
    without project actions (a browser editor without a page origin), and from an accepted Restart, Reset or Download
    backup (which stops the service), or a starter switch, until a new Helm document loads (`createProjectActions`).
    Reset is [Project: Service lifecycle](project.md#service-lifecycle)'s; its dialog says it deletes everything and
    starts fresh (karstbox: Download full backup keeps a copy). Deploy is [Browser runtime: Deploy](browser-runtime.md#deploy)'s;
    when it cannot run, its button shows why the same way (`DisabledReason`).
  - Starter, in the browser runtime once the page reports its starters: a pill naming the recorded starter that opens
    every offered starter with its description, the recorded one checked. Choosing another opens a dialog with Cancel and Switch, which posts `switch` with
    that starter's name; Cancel, Escape or the overlay post nothing. The page runs it as a Reset, then the new starter's
    start ([Browser runtime: Page lifecycle](browser-runtime.md#page-lifecycle)); the page asks about `?starter=` links.
  - Configuration: rows come from `configuration-settings.ts`; Helm holds no schema. A request names the digest it read.
    Nothing applies before a restart. Rows marked `common` show open; the rest, locked ones included, sit by group in a
    closed Advanced fold ending with Edit file; an invalid file opens both. A row whose file value waits for a restart
    says so. The browser runtime shows one line naming the image's template over a closed fold of every row's value, no
    controls; an edit refuses KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY. Row kinds are `boolean`, `choice`, `list`
    (strings with add, edit and remove), `options` and locked `value`. A `boolean` or `choice` control shows the value in effect
    (the file's, else the default), no separate Default; choosing the default's value removes the key, as does emptying
    a list whose default is empty. `set` writes the whole list and validates it: an invalid entry refuses
    KST_CONFIGURATION_INVALID and writes nothing. A `choice` option's `description` shows under its label as its
    accessible description. `agent.instructionSet` is kind `options`, the picker's radios and checkboxes; its default is `[]`, a change
    writes the sorted list, an empty one removes the key; an unknown or grouped pair refuses KST_UNKNOWN_AGENT_CONFIGURATION; a file value the controls cannot show reads as the value and "edit in file".
  - Secrets: `PUBLIC_` values show, others are write-only; Delete asks first. Add unfolds the section. A save's `applied` shows as one line
    ([Environment changes](project.md#environment-changes)); with project actions, `restart-required` or no `applied` restarts.
  - Packages (`dependencies-panel.tsx`): an add row, then a row per `direct` entry of the status: its locked version,
    else its specifier marked not locked, and a `dev` badge; a release package has a `Karst` badge and no buttons, the
    others Update and Remove, which asks first. Update all needs a non-release package and unfolds the section. The held, else last, change
    shows as one line; an accepted one names up to three packages it moved ("Package added: zod 3.23.8."). A held `confirmation-required` change's dialog lists the new packages and opens by itself once
    per change while the tab shows; Escape, the overlay or a failed Install close it undeclined, Review reopens it. A
    failed reread shows over the kept list; a 404 (history-sourced local) shows one line, reread on the tab's next show.
  - Privacy, in the browser runtime: Anonymous telemetry, a switch over the page's `telemetry` setting, with the
    page's Terms and Privacy links; disabled until the page reports the setting, and without a page origin.
- In a browser editor, the shell owns the page bridge (`createKarstboxBridge`), created once it has read the
  bootstrap, handed to Settings on the `[data-settings]` host and disposed with Settings. The shell posts `delivered`
  with its first delivery mark (`data-project-delivery`; `announceFirstDelivery`), with no Helm module loaded, and the
  bridge resends it on every binding; the page shows the frame then. The bridge holds a page report that arrives
  before Settings listens and delivers it to the first listener, since the page forgets a posted report; a frame
  reload before Settings mounts loses it. The replays screen's listeners pass `held: false` and hear only live
  reports. It drops a `starters` report (offered starters and the recorded one, `KarstboxPageState.starters`) whose
  names repeat or whose recorded starter is not offered.
- `mountSettingsPanel` posts `accepted` at the first accepted change (`announceFirstAcceptedChange`). Since it
  mounts after the first delivery, its first history status also counts when it serves another release than
  that delivery installed (`data-project-delivery-version`) or names a later revision than it serves: a reload
  serving its latest revision posts nothing; one serving another (a hold, a historical view) posts `accepted`.
- Download app answers the same `zipExport` bytes locally and in the browser runtime. A source checkout has no release
  exporter: both modes report KST_INSTALLED_PACKAGE_MISSING and Download app is disabled. The probe's modes come from
  the port's `databases` (`ProjectExportPortV1`); the browser runtime marks no default ([Browser runtime: Export](browser-runtime.md#export)).
- Logs shows the activity log's tail ([Project: Activity output](project.md#activity-output)) as read-only text, never
  as HTML. It reads on first show, then every 2 s while the tab shows, handing back the route's `cursor`, and stops on a
  refusal until the tab next shows; a failed read shows its reason and keeps reading. Lines already read stay. A read
  that says `truncated` shows one note and ends any open colour. It keeps the newest 2,000 rows or 2 MiB
  (`logs-model.ts`) and renders only the rows near its view, each measured as it renders (`list-virtualizer.ts`), so
  browser find sees only those. A row measured in the hidden tab keeps its size, and a reader away from the end keeps
  their place while the oldest rows go, hidden or not. SGR escapes colour the text and carry across lines; other control
  characters show as `\xNN` (`logs-ansi.ts`). The log's background, default text and sixteen named colours are Helm's
  `--ansi-*` tokens (`logs-theme.css`, Helm-only), light and dark, each colour at least 4.5:1 against
  `--ansi-background` in its scheme, also under the "application" theme; 256- and true-colour values stay computed. It
  stays at the bottom while the reader does. The log is a labelled region holding a plain list, so no row is read out.
- A text filter (case-insensitive, across colour spans) and Errors, Warnings and Info pills filter the rows held, not
  the rendered ones (`filterLogRows`). A row's level is the symbol after its stamp ([Project: Activity
  output](project.md#activity-output)); a row without one, and the skipped-lines note, pass every level filter, and no
  pill pressed shows all. A filter change goes to the newest match. While a filter applies, a `role="status"` line below
  it, outside the log, says how many lines match (the note not counted), changing only with that count.
- Resources draws samples through `watchResources`: in karstbox the page's ([Page](browser-runtime.md#page)) over the
  bridge, which re-sends the widest watched mode at each binding; natively the resources route, read 2 s after each
  answer while watched and the page is visible (`resources-route.ts`). A malformed sample is dropped. While Helm is
  open the footer slot watches `footer` and shows only the Resources icon (`footerState`): a dot for the level (amber;
  red, pulsing), the icon dimmed past 6 s, and a tooltip of the concern (karstbox: critical pressure, a row past the
  memory share; natively: machine memory) and the figures, "CPU 7% · Memory 15.2 of 29.0 GB" (karstbox: machine load
  and the Karst total); past 6 s "Server not reachable", if the last read got no answer, or "No recent figures" stands
  in place of the figures. A click opens the tab, which watches `tab` and a 1 s clock while shown: an Overview card of two tiles, each a label, the
  figure and a 10-minute chart (`chartPath`; karstbox: Machine load as steps and Memory; natively: CPU with Karst's
  share and Memory with the share of machine memory used), one status line ("Last 10 minutes · measured 42 s ago", or
  past 6 s "No new figures for 30 s", "Server not reachable for 30 s" if the last read got no answer), then a Processes card of a row per key: its label, karstbox lateness if sampled
  (`≥` a lower bound, `—` without a probe), natively CPU, a meter of its memory against the largest row's, and its
  memory or reason (a native total lacking a process's figure shows `≥` and names it). When pressure and every memory
  figure of at least one row are `unsupported` (outside Chromium), the footer slot draws nothing, the tab shows a
  centered "Not available in this browser" empty state, and each watch ends after that sample. Amber: in karstbox a
  row past 75 % of `jsHeapSizeLimit`, and the total; natively machine memory at 80 %, red at 90 %, on Linux only.
- Programs holds the program workspace, portalled by each panel so tools keep that panel's owner and application access.
  With no program selected it lists the project's programs (name, id, and one badge from `programBadge`: Generating, Not
  built yet, Unsaved or Last run failed); choosing one opens it. An open program shows a header (back to the list, its
  name and badge, and a menu: Change with the agent, Open its conversation, Close program), then what needs attention
  (Unsaved with Save and Discard; status alerts with Cancel run, Retry or Repair, split by `splitStatusLines`), then
  Tool, Source and History views. The tool stays mounted under the other views, and going back to the list keeps opened
  programs mounted; Close program unmounts one. While a program is in the tab's open-tools list, Helm's client holds it
  through `/__karst/program/view`, which keeps an unsaved application-created program alive whatever its state
  ([Execution](execution.md#program-lifetime-and-names)). Each panel bundle has its own workspace model over the shared
  open-tools list and reads the list again before it changes it or posts from it. A model posts `open: true` when a
  program opens, for every restored program when it starts, and for every open program again when the feed (re)opens; it
  posts `open: false` when a program closes or the 16-program bound evicts it. Unmounting a panel posts nothing; the
  client's end releases what it held. The channel sends these posts one after another, and a post with no answer within
  5 seconds fails so the next one goes. History shows the plain status record and the revisions with Restore. Source
  reads the program's head source through `/__karst/program/source` while it shows and shows each file's path and text
  in a `<pre>`, as text, never as HTML, with no highlighting or editing; a refusal shows as its code and message. The
  workspace model holds one source view, for the selected program; changing the selection closes it, so an answer that
  arrives for another program is dropped. It reads again on a change event for that program and when the feed opens.
- [Projection](projection.md) owns the Structure tab's content (its graph, area repairs, Structure
  view, inspector, palette); Helm gives it the host `[data-projection]` and the graph's side panel.
- Files, the Structure tab's third view, is [Projection](projection.md)'s too: it reads the
  accepted source, so it works with no conversation or Pi, and its viewer shares the side panel.

### Styling

- Helm markup is catalog components and Tailwind utilities with static class literals. The panel
  adds no UI dependency the catalog does not carry; Shiki and the graph library are shell assets.
- The settings-like tabs (AI and Settings) share one row grammar (`settings-layout.tsx`): a
  titled section over a card of rows, each its label and description at the start and its controls
  at the end, wrapping under them when narrow; Configuration's folds are rows that open in place.
- While Helm is mounted (its panel or its chrome), a pointer focus guard (`pointer-focus.ts`)
  replaces `HTMLElement.prototype.focus` in the page, the application's own elements included: after
  a pointer press, a script focus that does not set `focusVisible` asks for no focus ring outside
  text fields, until the next key press. The last Helm unmount restores the native `focus`.
- `gen-ui-style.mts` compiles one frozen stylesheet from `packages/helm/src/panel`,
  `packages/chat/src`, the browser launcher's view (`packages/browser-runtime/web/page-view`) and the
  catalog components they import. It is not part of the project's published stylesheet.
- The stylesheet opens with `@layer helm-override`, the document's first layer, whose `!important` rules only an inline `!important` outranks: Studio's frame (`[data-helm-shell]`, the header and footer and their rows) keeps its layout and text over a project's type rules (`footer { ... }`), and Studio's element keeps the place, size, fill and edge the shell sets per mode and animates. Then it declares `@layer properties;` and `theme, base, components, utilities` before any other rule, and carries the starter theme values in `@layer theme`. A project value wins in any layer or unlayered; a name the project never defines keeps the starter value.
- Its preflight and base rules are scoped to `[data-helm-shell]`, `[data-helm]`, `[data-history]`, `[data-settings]`,
  `[data-launcher]` (the launcher view's root), `[data-chat]`, `[data-helm-overlay]` (so a portalled popover takes
  Helm's font) and `[data-helm-dock]`, with `html`, `:host` and `body` rules rewritten to a Helm host's or the
  launcher's `:scope`, never a chat root's, which keeps the project's root styles; a Helm host's `h1`-`h6` keep its
  font over a project's heading rule. A project without Tailwind is not reset elsewhere.
- Panel utilities are ordinary global classes; the project's preflight and base rules apply to Helm. The project's
  utilities come later in the same layer, so a Helm class that must beat a catalog class is marked important
  (`border-b-0!`); `helm-cascade-browser.test.ts` compares the rendered Helm with and without the catalog's utilities.
- The activity list's own rules (step marker, row hover and open surface, new-row fade, the live line's fold, the
  reasoning and writer viewports and their reduced-motion forms, the plan tasks' keyframes) are a literal block in the generator,
  global like the utilities, so an application's `[data-chat]` gets them too. Live text is the catalog's `ShimmerText`
  (the theme's `shimmer` utility): one animation sweeps a highlight across text painted through `background-clip: text`,
  so no copy of the text can slip off it; a trailing "…" becomes three dots outside it that brighten in turn. Reduced
  motion hides the shine and stops the dots. A step marker's halo takes the host's background from `--chat-surface`
  (Helm sets it to `--color-sidebar`; unset, `--color-background`).
- Appearance's project rows read the application's theme and default mode from, and save them to, the app
  stylesheet through its routes: one revision each, titled `App theme: <label>` or `Default app mode: <mode>`; the text
  edits are `@karst/authoring-surface/app-stylesheet`'s, which `app.update` also uses, and `app-stylesheet.ts` holds the
  save; a KST_SOURCE_TARGET_STALE refusal rereads and applies the edit at the new head once more. A row shows the sheet
  last read (again as Settings mounts, as the row opens, and on a `karst:color-mode` that changes the computed theme
  or mode); it is disabled while saving or refused, a problem showing under its card. karstbox saves the same way.
- Helm's appearance is a mode (follow the application, the default; system; light; dark) and a palette (follow the application, the default; `default`, the starter's values; a catalog theme id), kept per browser in `localStorage` (`karst.helm.mode`, `karst.helm.palette`; `helm-theme.ts`, the look itself `@karst/catalog/helm-look`). Settings' Appearance rows store a choice and announce it on the document (`karst:helm-appearance`, whose detail the chrome owns as a stored value); the chrome applies it. It changes Helm only: it writes the aside's `data-helm-*` marks to `<html>` too, for what follows it outside the aside (`:root:has()` there restyled the whole page), and never `data-kb-theme`. The page counts as dark with `.dark` or `[data-kb-theme="dark"]` on `<html>` or `<body>`. The application's theme is the computed `--karst-theme` on `<html>`, read again on `karst:color-mode`. While the page has the mode Helm wants and the palette follows or equals the application's theme, the aside carries no mark and Helm takes the page's theme values, a project's included. Otherwise (`helmOverride`) the aside carries `data-helm-theme` with the wanted mode, plus `data-kb-theme` for dark, and `data-helm-palette` with Helm's own palette or, while it follows, the application's theme when that is a catalog theme, with `data-helm-palette-colors`: only that theme's colors and shadows apply, and the fonts and radius stay the page's, a project's own included; following `default` sets none, so a project's own values apply. The launcher has no page to take them from, so there a followed theme brings its fonts and radius. Helm also records the application's look for the browser runtime's launcher, which shows while no application renders: `karst.helm.app-mode` (`light` or `dark`, as the page counts it) and, once a stylesheet names a theme, `karst.helm.app-theme` (the catalog theme, else `default`).
  Under `data-helm-theme` alone, the stylesheet's `@layer theme` redefines the raw theme names and rebinds every `--color-*` name, since `@theme` resolves those on `:root`; Helm then shows the starter's values, or a project's own under `[data-kb-theme="dark"]`. Under `data-helm-palette` the generator's unlayered rules, appended after the compile, set that palette's light values, and its dark values with `data-helm-theme="dark"`, from the catalog theme files (`default` from the starter theme, its radius and fonts included), and rules for every palette rebind the `--color-*`, `--radius-*` and default font family names; the fonts and radius, values and bindings, are rules of their own that `data-helm-palette-colors` turns off; the shadow utilities read `--shadow-*` where they apply. Only names the compiled stylesheet or Helm's graph reads are kept, and a dark value equal to its light one is left out, since the light rule matches in dark too. Unlayered, the values a palette sets win over a project's inside Helm; the Karst-only tokens (`--info*`, `--success*`, `--warning*`, `--error*`, `--tag-*`) are in no palette, so under a forced mode they come from the layered `data-helm-theme` rule, and a project's own `[data-kb-theme="dark"]` values of them win under forced dark.
  The stylesheet carries the `@font-face` rules of the families a kept font stack names, once each, renamed `Helm <family>` there and in the stacks, so they never replace a family of the application's page. The resize handle, a sibling of the aside, follows it through `data-helm-shell-resize`, the dock's host through `data-helm-dock` (the shell sets its frame colour, `--helm-dock-frame`, on `body` from the page's primary), and overlays Helm portals to the body through `data-helm-overlay`, written at each Helm call site and, for chat parts, through `ChatController.overlayMarks` and `HelmQuestions.overlayMarks`, which an application's chat leaves unset.

### Exposure

- Host and `Origin` admission, and which POST routes must carry an `Origin`, are [Project:
  Endpoints](project.md#endpoints)'s.
- Helm routes require an issued client id. There is no bind restriction and no operator
  authentication: on a non-loopback bind anyone reaching the port drives the agent with the
  developer's provider credentials ([trust class](product-invariants.md#trust-class)).

## Limits

- Pi is the only backend. A remembered Claude selection is ignored for Helm.
- A classifier turn and a terminal attachment write no turn record. The record's outcome reads the last assistant message, not `agent_settled`'s `aborted`: an abort after that message finished reads `finished`. A Pi event that does not decode is not counted.
- The attachment view reports `terminal-held` while a terminal agent is attached and the conversation has no child yet (`syncAttachment` in `helm-session.ts`). It reads Helm's copy of the attachment registry, which authoring posts whole as an `agent-attachments` event on each change. The panel neither shows it nor refuses Send for it. A live child whose own attachment is gone reports `none` and is `context-invalidated`, so the composer refuses Send.
- Project code in the same application can call Helm routes and read panel state, DOM and the client
  id on `<html data-project-client>`.
- Helm's own chats send images (PNG, JPEG) and UTF-8 text files; other files (PDF, office documents,
  archives), compact chats, program and application chats and the host queue (`send`) send none.
- Each attachment read reads the whole session file.
- A screenshot or file may hold a secret. It goes to the provider, stays in the session file, and
  project code in the same application can read it through the read routes, as it can typed text.
- Logs shows only the activity log. The application's own output is not captured ([Project: Activity
  output](project.md#activity-output)), so a `console.log` in server code does not appear. Nothing
  redacts the log: a secret in a failure message or a browser report shows to an author (HRD-428).
- A source edit's row shows the requested change ("Requested patch (not an applied diff)"), not an
  applied diff; only a result's `modules` carry applied diffs.
- The source-view control is off; the `@` picker's Files read the project's default view, and its
  Routes list the first page of route rows.
- A project value set in `@theme` but used by no project class ships no variable for Helm to take.
- Dark values set below `<body>` do not reach the theme names Helm reads, and a project that turns
  dark through a media query alone counts as light, so forcing light leaves Helm on its values.
- Under a dark page with Helm forced light, `dark:` utilities still match inside Helm (`.dark *`).
- Until the chrome's module runs, Helm shows the page's theme.
- Helm knows the application's catalog theme, not a project's own values over it: a palette equal
  to the application's theme marks nothing in the page's mode, and following a catalog theme under
  a forced mode shows the theme's values without the project's changes to them.
- A palette keeps only the names Helm's compiled sheet reads; project or program UI rendered inside Helm that reads
  another (`--chart-*`, `--sidebar-primary`, `--destructive-foreground`) takes the value it has without a palette.
- The project rows read the app stylesheet on open and when the page's theme or default mode
  changes; an accepted change of the app stylesheet that changes neither shows on the next open.
- A project cascade layer declared before `theme` is ordered after `utilities`.
- A Helm or catalog change in a source checkout reloads the document; there is no in-place remount.

## Decisions

- With no saved selection the Pi model is recomputed from the catalogue at each start, never saved, so a Pi upgrade that lists a newer Terra or Sonnet runs it. Rejected: saving it at first login.
- The next-step ideas and chat titles switches are fields of `classifier.json`, saved through `save-classifier`, though
  neither is a classifier setting: a boolean did not earn its own file, store and command.
- Next-step ideas are on by default: a live call cost about $0.00006, too little to justify hiding
  them behind a switch the person must find; off by default was rejected.
- Next-step ideas come from a separate tool-less call, not a turn of the conversation's agent: a
  turn would write to the history every later turn rereads, hold the composer and keep write tools.
- No automatic turn follows a page failure; the person asks for the repair. Rejected: automatic repair rounds after a
  saving turn, which spend model turns nobody asked for, and keeping them for late failures only.
- A `hover` step extends each `:hover` rule's selector list in place rather than inserting a twin rule after it: the program style registry addresses the rules of `@layer utilities` by position (`program-style-registry.ts`), and an inserted rule would shift them.
- A turn's plan heads its card, with its tasks inside, so its progress and its outcome icon read as one block. Rejected:
  a task list as its own timeline block under the card, which drew two blocks per turn.
- Only saved files with a component count toward `rendered`. Rejected: every saved path, which no data save can show.
- A replayed difference that only describes the person's tab or navigation (`rendered`, a page run's `ended:` code) is a note, not a divergence: the recording does not hold where the tab was, and it changes no later scripted call. `step-<n>:` codes stay divergences, since they record what the agent's actions did. Rejected: stopping on any differing field, which stopped replays at the person's own navigation.
- A recorded diagnostic code that Karst's registry no longer holds is a note ("… is no longer in Karst"), not a divergence: the service marks it `retired` in the replay view (`withRetiredCodes`). A recording made before a notice was removed otherwise stops at the first call that carried it. Rejected: replaying on the recording's Karst commit, and re-recording after each such change.
- An `app_act` step the recording refused is not run in a replay; the tab answers the recorded refusal, and the row
  notes it: the refusal came from the person's tab at that moment (its scroll, a menu's text), so running it again
  can succeed and change data the recording never changed. Rejected: running the step and reporting the different
  outcome as a divergence, which stopped the replay or let it write rows the recording never wrote.
- The dock shows beside Helm on every tab, Chat too, so one chat can show two composers. Rejected: hiding it while Helm is open on Chat, which took the dock away whenever Studio showed the chat.
- Helm stacks above an app's modal overlay always, and the part of an app dialog or popover that overlaps Studio or the dock's card is under Helm: a press or Escape in Helm must never close or change the app's dialog, during a run or outside one. Rejected: Helm on top only during runs, and centring the app's overlays in the application pane.
