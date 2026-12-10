# Browser runtime

## Scope

The browser runtime runs a whole Karst project inside one browser tab: the
`karst start` process tree, its storage and its network, on the visitor's machine. It owns:

- the thin Node layer: browser-node (a vendored fork of node-worker) supplying Node builtins and a
  shared filesystem to plain browser Workers;
- the platform composition the `browser` release variant bundles in place of `@karst/os/node`;
- the supervisor that starts the service process, owns every process and thread Worker, and tears them down;
- the in-memory filesystem, the storage-backed folders, the installed-package mount (packs,
  byte cache, load set) and the browser durable stores' names, locks and commit boundaries;
- the guest network: runtime `fetch` routing, the HTTP and WISP relay routes and the sandbox CSP;
- the runtime image: its version identity, packs, late groups, lowered modules and boot settings;
- starter bundles and the seed history an empty browser project opens from;
- the browser Pi binding: the Pi Worker's platform, the model bridge and the login allow-list;
- the page: support check, screens, one-tab lock, crash policy, Reset, Export, backup and the
  page side of the editor bridge.

It hands the history-sourced opening and the project's dependency transaction to
[Project](project.md); accepted history's SQLite store contract and durability point to
[Accepted history](accepted-history.md); how an admitted revision is compiled, delivered,
activated and served in any browser, including the preview frame's shell, to
[Client delivery](client-delivery.md); the application host and executors to
[Execution](execution.md); the project database, PGlite or SQLite, to [Data](data.md); the Helm panel,
including the editor side of the bridge, to [Helm](helm.md); type checking and the host-path
refusal to [Preparation & admission](preparation-and-admission.md); the authored `node:` rule under
the profile to [Authored dialect](dialect.md).

Packages:

- `packages/browser-runtime/web/`: `supervisor.js` (`RuntimeSupervisor`), `runtime.js` (process
  launch data, registries, teardown), `boot.js` (per-realm initialization), `protocol.js` (broker and
  port framing), `fetch.js` and `fetch-classes.js`, `guest-relay-hosts.js`, `sandbox-network.js`,
  `folders.js`, `folders-worker.js`, `folder-packs.js`, `host-folders.js`,
  `host-folder-volume.js`, `node-modules.js`, `runtime-image.js`,
  `image-files.js`, `image-workers.js`, `image-service-worker.js`, `image-pack-worker.js`,
  `module-route.js`, `preview.js`, `control-client.js`, `export-project.js`,
  `exit-diagnostic.js`, `runtime-boot-error.js`, `page.js`, `lifecycle.js`,
  `bridge.js`, `resources.js`, `stores.js`, `support.js`, `codes.js`, `status-display.js`, `index.html`,
  `page-view/page-view.tsx` (the launcher view), and `page.css`, the stylesheet of every HTML page in
  this directory.
- `packages/browser-runtime/src/`: `platform.ts` (the browser `@karst/os/node`), `runtime/`
  (`process.ts`, `channel.ts`, `http.ts`, `locks.ts`, `guest-factory.ts`, `broker.ts`, `network.ts`,
  `owned-directory.ts`, `hold.ts`), `image.ts` (image build), `lowering.ts`, `starter-bundles.ts`,
  `starter-build-workers.ts`, `page-view-build.ts` (the launcher view's compile), `headers.ts`,
  `origins.ts` (local origin server),
  `preview-service-worker.js`, `pglite-worker.js`, `sqlite-worker.ts`, `relay-image.ts`, `http-relay-handler.js`,
  `provider-bundles.ts`.
- `packages/browser-runtime/src/node/`: browser-node (`LICENSE`, `PROVENANCE.md`); its build is
  `packages/browser-runtime/scripts/build-browser-node.mjs` over `node-pins.json` and
  `node-patches/`, which image assembly runs on the checkout (`browser-node-image.ts`), not inside
  the release.
- `packages/os/src/`: `browser-profile.ts` (profile selection, boot configuration),
  `browser-layout.js` (host paths), `browser-storage.js` (storage identities), `browser-sqlite.ts` (accepted history on OPFS), `browser-sqlite-driver.ts` (quota
  observation, the VFSes sqlite-wasm leaves uninstalled and the statement cache both SQLite adapters share), `sqlite-worker-protocol.ts` (the SQLite
  Worker's messages), `shared-channel.ts` and `shared-byte-channel.js` (launch-channel rings),
  `path-owned-directory.ts`.
- `packages/project-service/src/`: `dependency-browser-runtime.ts`, `browser-late-image.ts`,
  `browser-helm-launch.ts`, `browser-pi-library.ts`, `browser-pi-worker-platform.ts`, `browser-pglite-infrastructure.ts`,
  `browser-pglite-remote.ts`, `browser-sqlite-infrastructure.ts`, `browser-sqlite-remote.ts`,
  `browser-store-worker.ts`, `locked-mutation-lease.ts`, `storage-folder-failure.ts`,
  `admitted-starter-producer-command.ts`, `admitted-starter-history.ts`, and the profile
  branches of `node-project-service.ts`, `runtime.ts`, `source-mode.ts` and `project-env.ts`.
- `packages/karst/scripts/assemble-release.mjs` (the `browser` variant),
  `build-runtime-package.mjs` (the export's runtime-only `karst`).

## Contract

### Profile selection

The profile is `browser-runtime` (`BROWSER_RUNTIME_PROFILE`). A process selects it only through
its environment; a boot configuration file alone selects nothing.

| Variable | Value |
|---|---|
| `KARST_RUNTIME_PROFILE` | `browser-runtime`; absent selects native; any other value refuses. |
| `KARST_RUNTIME_BOOT_CONFIG` | Absolute path of the image's `boot.json` (`/runtime/boot.json`). |
| `KARST_RUNTIME_IMAGE_VERSION` | The image version (64 lowercase hex). |
| `KARST_BROWSER_PREVIEW_ORIGIN` | The origin the service process advertises and the preview route registers with. |
| `KARST_BROWSER_PAGE_ORIGIN` | The page's origin. |
| `KARST_BROWSER_GUEST_NETWORK` | `relay` when the page configured a relay (HTTP, WISP or both); otherwise absent. |
| `KARST_BROWSER_PHOTO_SEARCH` | `on` when the start asked for photo search and the site's photo route has a key; otherwise absent. |

`readValidatedBrowserRuntimeProfile` (`profile.ts`) reads and validates `boot.json` once per process
and image and returns a `BrowserRuntimeProfile`: boot path, image version, pack list, authority
manifest (profile, substitute package names, readiness and probe timeouts, executable
exclusions), substitute pins (`@tailwindcss/oxide-wasm32-wasi`, `lightningcss-wasm`,
`esbuild-wasm`, `@sqlite.org/sqlite-wasm`, each with version and integrity) and lowered packages.
The service process also requires both origin variables under the profile. The browser runtime opens
history-sourced projects only: `startNodeProjectService` refuses a configuration with
`authoring.nativeFilesystem: true` (`folder-sourced`) before it takes the project lease, so no folder binding,
snapshotter or capture timer runs under the profile. Every failure is KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID with a closed
`reason` (`BrowserRuntimeProfileReason`).

### Runtime image

An image is an immutable tree with a `boot.json` (`ImageBootConfig`, `image.ts`) and content packs.

| Identity | Commits to | Excludes |
|---|---|---|
| Image version | `sha256Hex(JSON.stringify({ assemblyRevision, assemblySourceHash, pins, payloadSource }))` (`imageVersion`, `image.ts`), in that key order: the assembly revision, the assembly source hash, the pins in `image-pins.json` and the payload's workspace snapshot commit. The snapshot leaves out paths the release build never reads (`BROWSER_PAYLOAD_SOURCE_EXCLUDED` in `packages/browser-runtime/scripts/build-payload.mjs`: docs, starters, `test/` and `bench/` folders, the harness, `scripts/` except `ascii-javascript.mjs`, which release assembly imports, `tools/`, every `web/` file except the three the release bundles, and browser-node's sources and recipe except `src/node/shared/shared.js` and `src/node/LICENSE`, which the release reads), so an edit there reuses the payload. The source hash is SHA-256 over `path · 0x00 · bytes · 0x00` for each `ASSEMBLY_SOURCES` path in list order, then each browser-node build input (`browserNodeInputs`). | Pack bytes, compression, host build paths. |
| Pack path | `packs/<sha256 of the compressed bytes>.pack`. | — |
| Starter content hash | `sha256:` over the starter's `routing` and its `[path, content]` list, plus its manifest and `[path, sha256]` asset list when it has either (`starterContentHash`, [Catalog: Starters](catalog.md#starters)). | The image. |
| Starter lineage | `session:`/`epoch:` ids derived from the image version and the starter content hash (`starterHistoryIdentity`). | — |

- **Payload.** The `karst` release built from the workspace snapshot commit as the `browser`
  variant, plus the starter project tree (`starter/`, with its installed `node_modules` and no
  `src/`, `public/` or opening). The variant resolves `@karst/os/node` to
  `browser-runtime/src/platform.ts`, `@karst/crypto` to its browser binding, Pi's library loader to
  `browser-pi-library.ts` (the image's Pi bundle) and the Pi Worker's platform to
  `browser-pi-worker-platform.ts`; a build that bundles the Node platform or crypto binding fails.
  The image leaves out `dist/agent-mcp-proxy-main.js`, `karst agent`'s stdio MCP proxy, which the
  browser runtime never runs.
- **Packs.** Each pack is a zstd frame (level 12) of `u32le directory length · JSON directory ·
  payload`; a directory entry is `{ paths, offset, size }`, so one content serves every path that
  names it. `boot.json` lists `{ path, size, rawSize, encoding: "zstd", late? }`. A server may send a
  pack with `Content-Encoding: zstd`; the page tells a frame from a decoded archive by the zstd
  magic and checks the matching size. Packs carry no runtime hash catalog; integrity is the
  pinned download check at build time.
- **Pi bundle.** The image rebuilds Pi's library bundle (`index.js`, which re-exports
  `chunks/library.js`, and their chunks) from Pi's published unbundled `dist/` with Pi's own
  esbuild options and externals, in place of Pi's shipped bundle entries. The library's code sits
  under `chunks/` beside the lazy entries it loads by relative path. Pi's executables (`cli.js`,
  `bin.pi`'s shim; `cli-runtime.js`; `rpc-entry.js`) leave: no browser runtime path runs Pi as a
  process, and the payload's installs have no `.bin`. The rebuild replaces `dist/utils/syntax-highlight.js` with plain text and
  `dist/core/http-dispatcher.js` with a module whose dispatcher and proxy calls do nothing, so
  neither highlight.js nor undici is in it. Code the browser runtime never reaches is replaced by modules
  of the same exports that refuse on use with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `module-unavailable`, naming what the
  browser runtime lacks: the provider APIs only unadmitted providers' models use, the OAuth flows
  `KARSTBOX_LOGINS` does not name, llama.cpp's classifier, the TUI's 3D easter egg, Pi's unbundled
  extension loader (a bundled Pi loads extensions through `jiti-static-loader`) and the HTTP proxy
  agent. Pi's other lazy entries stay as shipped. A Pi without a replaced module or lazy
  entry, or a rebuild that still holds highlight.js or undici, fails the build
  (`rebundleBrowserPi`). The rebuild names its chunks the same in any directory: replaced modules
  enter esbuild under paths relative to Pi, because esbuild hashes a plugin module's path into its
  chunk name. The release tree's rebuild is copied into the starter, so packs store one Pi bundle.
  Pi's unbundled `dist/` then leaves; native Karst runs Pi's own bundle.
- **Late groups.** `agent` (Pi's bundle and packages only Pi reaches), `pglite` (PGlite's wasm, data
  and archive files), `host` (page-fetched host assets, whose packs are never fetched), `export`
  (the release's runtime-only `karst` archive, `karst/runtime/karst.tgz`, which an export reads with
  `readBrowserLateImageFile` and embeds, the starter's copy stripped; and under
  `karst/runtime/node_modules` the stock `@solidjs/signals`, `filesystem-routing` and `radix3` at
  the export lockfile's versions (`image-pins.json` `export`), which the Cloudflare tab build reads
  with `readBrowserLateImageFiles` over the boot files that share their bytes). Boot loads every
  non-late pack. The service process installs the `agent` group when Helm opens or on its first Pi use
  (`installBrowserLateImage`) into `/.browser-runtime/late-starter`. Once the service process
  spawns, the supervisor fetches the `agent` pack at low priority, unawaited and ignoring failures,
  at the URL the image Service Worker reads, so the install's read is answered from the HTTP cache;
  a pack the HTTP cache already holds is not read (`only-if-cached`, same-origin images only). The
  fetch and the read of its body run in a dedicated Worker (`agent-pack-prefetch.js`, outside the
  image Service Worker's scope), terminated when the read ends or the runtime stops, so the body's
  delivery stays off the page's main thread, which answers synchronous filesystem calls. The image
  Service Worker serves `pglite` files to the PGlite Worker.
- **Script cache.** The image Service Worker answers a `.js` or `.mjs` image file outside `packs/`
  and `host/` from Cache Storage, and a hit is the `match()` response itself, which keeps Chrome's
  code cache ([Decisions](#decisions)). The cache is named
  `karst-image-scripts-<image version>-<digest>`, the digest being FNV-1a of the header row the
  Service Worker holds for its life (`originHeaders`). Entries are keyed by the request's
  `/host/image-v/<version>/` URL. An image's bytes never change, and a changed row misses instead of
  serving stale headers. A hit does not ask the page, read a pack or write the cache. A miss answers
  the bytes it read, from the page or a pack, and writes them in the background (`event.waitUntil`).
  A Cache Storage failure, including a failed read or a write over quota, only loses the saving: it
  never fails or changes the answer. The first open in a Service Worker's life deletes every other
  `karst-image-scripts-` cache, after that open and without holding up the answer, so an old image's
  copies do not accumulate. Reset keeps the cache. The filesystem route does not use it.
- **Contents.** `karst/` (release), `starter/`, `node_modules/` (pinned npm packages: the substitutes, PGlite,
  sqlite-wasm, `chokidar`, `readdirp`, `fzstd`, `fflate`; a package whose tarball has no license text, or that
  a pin's tarball bundles without one, gets the text checked in under
  `packages/browser-runtime/image-licenses/` as its `LICENSE` (`PIN_LICENSES` in `image.ts`; a bundled
  package's text sits under its pin's `bundled/`), and a tarball with its own `LICENSE` there fails the
  build), `browser/` (the lowered twins of `karst/node_modules`, sqlite-wasm and Pi's bundle, the CommonJS
  facades, builtin shims, unavailable stubs and `lowered.json`; `karst/dist`'s ES modules are lowered in
  place), `providers/` (esbuild, lightningcss, Oxide and the PGlite and SQLite Workers), `module-runtime/`
  (the module executor's prebuilt runtime bundles), `release-library/` and `shell-assets/` (outside the
  packs), `host/` (browser-node with its `THIRD_PARTY_NOTICES.md`, epoxy, image Service Worker files, the
  preview host files, and outside the packs the launcher view `page-view.js`). browser-node is built once per
  input set (its inputs, the root lockfile, Node and the trace flag) and reused from
  `downloads/browser-node-build`. The JavaScript under `host/`, `providers/` and `module-runtime/`, and
  the launcher view, is written in ASCII (`asciiImageJavaScript`, `asciiImageModule`; `asciiJavaScript` of
  release assembly), since one non-ASCII character makes V8 hold a whole module at two bytes per
  character; non-ASCII the pass leaves fails the build. Assembly strips development-only files from installed packages (source maps,
  TypeScript sources, changelogs) and `@lucide/solid`'s `dist/cjs` and `dist/esm` but their entries: the
  extension build resolves icon imports to the package's `dist/source` files and the checker reads its
  `dist/types`; an export's Lucide transform, which the Cloudflare tab build runs, resolves the `cjs` entry
  and reads the `esm` entry's icon list. The image has no `frozen/lucide/` server assets, which only the Node
  release carries, because the browser runtime refuses server-rendered UI
  (KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED).
- **Lowering.** Image assembly lowers every top-level release module, sqlite-wasm and Pi's library
  entry once to native ES modules; a lowering failure fails the build. A module under an
  `inPlace` prefix (`karst/dist/`) is lowered in place: its lowered text replaces the original in
  the packs, at the release path and at its starter copy's (`copies`), which gets the same bytes;
  every other lowered module is a twin under `browser/`. The build host's staging tree keeps the
  originals, which the host producers run under native Node. A CommonJS module under an `inPlace`
  prefix fails the build. `lowered.json` (schema `karst.browser-lowered.v1`) records the lowered
  modules, the `inPlace` prefixes, static and literal dynamic import targets, CommonJS
  dynamic-import offsets and the copies, verified on the originals (the starter's installed
  `karst/dist` is the release's).
- **Producers.** The module executor's runtime bundles, the release library and shell asset files
  and every starter's admitted history are produced on the build host by the release itself under the image's
  profile, in a `bwrap` sandbox that mounts the image at `/runtime` and the project at `/workspace`.
- **Release library.** After the packs and `boot.json` are written, the release writes every module
  it serves under `/m/r/` as `release-library/b3-<hex>.js` (`BROWSER_RELEASE_LIBRARY_DIR`;
  `--produce-release-library`, `project-service-host-child.ts`): the base library from
  `frozen/client-library.json` and every module of its own decode of `frozen/library-partition.bin`,
  the lazy resolver, the Router bundle and the generated Lucide modules included. Each file's bytes
  are hashed against its URL, and a mismatch fails the build. The files are outside the packs, since
  no guest reads them; the image version covers them through the payload commit.
- **Shell assets.** In the same step the release writes every member of its frozen shell asset manifest
  (`frozen/project-browser/project-shell-assets.v5.json`) as `shell-assets/<file>`, the manifest's
  `project.<hex>.<extension>` name (`BROWSER_SHELL_ASSET_DIR`; `--produce-shell-assets`), each hashed against its
  content id. The guest's copies stay in the packs: the gateway still reads them.
- **Launcher view.** The release library producer also writes what the launcher view binds to
  (`BROWSER_PAGE_VIEW_BINDINGS_FILE`, `PageViewBindings`): its base library's `/m/r/` URL (for
  `solid-js`, `@solidjs/web` and `@solidjs/signals`), the `karst/catalog` partition root's
  (`libraryPartitionSpecifierUrls`), and the shell manifest's UI stylesheet and shell stylesheet
  paths. The build host takes that file out of `release-library/` and compiles `web/page-view/`
  with `@solidjs/compiler` (DOM output, no hydration) and esbuild into one module,
  `host/page-view.js` (`buildPageView`, `page-view-build.ts`), whose only imports are those URLs and
  whose stylesheet paths are constants. Any other package import, or a relative import that resolves
  outside `web/page-view/`, fails the build; type-only imports are erased first. Every file under
  `web/page-view/` but its stories (`*.stories.tsx`, loaded only by `tools/storybook`) and
  `page-view-build.ts` are assembly inputs, so a change to any changes the image version. Beside it,
  `host/page-view-preload.json` (`pageViewPreload`, `page-view-preload.ts`, also an assembly input) lists
  what the view loads before its first render: its static `/m/r/` module graph breadth first, its two
  stylesheets, and the one Latin `"DM Sans Variable"` face in them (unicode range from U+0000); a missing
  module or stylesheet, or not exactly one such face, fails the build.
- `IMAGE_ROOT` is `.karst/browser-runtime-image` in the checkout; `ensureImage` reuses a tree
  whose version and packs are intact and whose host dist holds the starter producer
  (`admitted-starter-producer.js`); otherwise it rebuilds.

### Processes

The page owns one runtime (`createRuntime`, `runtime.js`) per run. Every Karst process and
thread is a dedicated guest Worker (a Web Worker running `src/node/guest/`) with its own globals,
`process` and module registry. The service process is the root, pid 1, running `karst start`;
every other process descends from it.

| Process | Started by | Notes |
|---|---|---|
| The service process | Supervisor (`launchRoot`) | `node /runtime/karst/dist/bin.js start --port 3000`, cwd `/workspace`; env `KARST_RUNTIME_PROFILE`, `KARST_RUNTIME_BOOT_CONFIG`, `KARST_RUNTIME_IMAGE_VERSION`, `KARST_BROWSER_PREVIEW_ORIGIN`, `KARST_BROWSER_PAGE_ORIGIN`, `KARST_BROWSER_GUEST_NETWORK` when a relay is configured, `KARST_BROWSER_PHOTO_SEARCH` when the photo route has a key, `HOME=/home/karstbox` and `TMPDIR=/tmp` (`supervisor.js`). Serving runs on its main thread and authoring in the authoring thread (boundary mode `worker`, the default, as natively; [Project](project.md#service-lifecycle)). The harness-only `boundaryMode` sets `KARST_BOUNDARY_MODE`; `direct` runs both on the main thread. |
| Authoring thread | The service process, guest `worker_threads` | A thread of pid 1 running `/runtime/karst/dist/authoring-worker.js`, started after serving composes. It takes the mutation lease and holds accepted history, the dependency state, the authorities and the agent server, and launches the host children and the Strada LSP; the lifecycle supervisor stays on the main thread with serving. |
| Host child | The authoring thread through `ProcessLauncher` | Application server; its launch channels are shared-memory rings. As on Node, one spare server Worker waits booted through `runtime.js`, Solid, the `nf` group and the server ambient globals ([Execution](execution.md#server-execution)), and a schema-only change swaps the running Worker's collection schema in place ([schema revisions](execution.md#in-place-server-module-re-import)); ESM server modules never re-import. |
| Pi Worker | The service process, guest `worker_threads` | A thread of pid 1 running `/runtime/karst/dist/pi-worker.js`, once Helm's events stream opens (a warm start), or on the first Helm conversation or Pi call; one for every conversation, each a Pi SDK session. Karst's extension runs the agent MCP proxy inside it, so Pi starts no process. |
| Strada LSP | The authoring thread through `ProcessLauncher` | Runtime script. |
| Threads | `WorkerFactory` | Share their owning process's pid. |
| PGlite | The service process's serving side, browser `Worker` | Dedicated Worker running `providers/pglite-worker.mjs`. |
| SQLite | The service process's serving side, browser `Worker` | Dedicated Worker running `providers/sqlite-worker.mjs`; holds the project's one SQLite connection. |
| Folder handler | Page | One Worker for every storage-backed folder. |

A guest Worker's URL fragment `#pid=<pid>[.t<thread>]&g=<generation>` (the page's runtime count from 1)
names it for memory attribution; `runtime.guests()` lists the live ones.

browser-node's process host (`process-host.ts`) answers `browser-node:launch` and
`browser-node:signal` from every Worker; guest `child_process.spawn` starts children with that
launch, and `ProcessLauncher` is that `ChildProcess` (`browser-node/runtime`'s `spawn`) with the
launch rings as launch data. Piped stdio crosses as transferred web streams; `inherit` output
goes into the launcher's own stdout or stderr. When the thread or process that launched a child
ends first, the child's stdin ends and its piped or inherited output is dropped, counted in one page
`output` line when the child ends; a launcher that ends while its child's Worker boots gets the
launch refused (`ESRCH`) and the child ended. The process host refuses every start once stopping; the page's
`prepareRun` (`runtime.js`) gives the child its launch rings. The page answers broker
requests (`karst:` ops): `channel.listen`/`unlisten`/`connect`, `http.serve`/`unserve`/`connect`
and `fetch`. Pids are page-wide. Channel addresses and HTTP servings live in page registries keyed by address and by
`host:port`; every loopback spelling and the absent host key as `127.0.0.1`. Port 0 allocates from
49152–65535. A connect mints a `MessageChannel` and hands one end to the listener; after that the
page is out of the data path. When a process or thread ends, the page drops its registrations and
closes its launch rings, and the parent ends of the rings of every live child it launched, so a
child watching a lifeline ring (a host child) ends with a thread that launched it, as with a native
Worker's pipes.

The browser `@karst/os/node` (`platform.ts`) maps each port: `ProcessLauncher`,
`ChildChannels`, `ProcessIdentity` (`runtime/process.ts`); `WorkerFactory` (`runtime/guest-factory.ts`);
`DuplexChannel` over MessagePorts (`runtime/channel.ts`); `HttpEndpoints` as fetch-style handlers
over counted port pairs (`runtime/http.ts`); `ProcessLocks` and `ActivationLock` over Web Locks
(`runtime/locks.ts`); `OwnedDirectory` path-retaining with `karst/publish/` locks;
`HostNetworkFacts` with no gateway, `nodeEgress` equal to the relay's presence, and `photos` with
`KARST_BROWSER_PHOTO_SEARCH` ([Photo route](#photo-route));
`AcceptedHistoryDatabase` through `initializeBrowserAcceptedHistoryDatabase` only, which opens in the
authoring thread: its realm holds the history writer lock and the SAH pool.

### Supervisor interface

`RuntimeSupervisor` (`supervisor.js`) is the page's only handle on a runtime.

| Operation | Result |
|---|---|
| `start(options)` | Resolves once the service process printed `control: <path>` and the preview route registered: `{ processId, controlPath, previewUrl, imageVersion, timings, createIframe, exited }`. Rejects KST_BROWSER_RUNTIME_SUPERVISOR_FAILED (`isolation-unavailable`, `boot-timeout`, `process-exit`, `launch-failed`, `network-unsupported`, `starter-bundle-invalid`), KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID, or a folder's KST_BROWSER_STORAGE_QUOTA_EXCEEDED/KST_STORAGE_FOLDER_UNAVAILABLE. |
| `stop()` | SIGTERM, up to 10 s grace, then every Worker terminated, registries cleared, VFS disposed, folders closed, and no `karst/` Web Lock held within 5 s. |
| `kill()` | SIGKILL to the service process; teardown follows as for any exit. |
| `request(request)` | One HTTP request to the service process's port 3000 as the page (`preview` peer). |
| `inspect()` | `{ ok, service: "running", status }`, `{ ok, service: "starting" }`, or a coded refusal; waits only for the service process's control channel or exit. |
| `exportProject({ name, database?, runtimeUrl? })` | `database` (`sqlite` · `postgres`; absent, the project's default) goes on the running service process's control request. `{ ok: true, files }` or a coded refusal; without a running service process, KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `launch-failed`, starting nothing. An invalid name, another `database` or a non-string `runtimeUrl` throws KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `launch-failed`. |
| `spawnDriver()` | Harness only: launches the CommonJS driver given to `start` beside the service process. |
| `teardownFailed`, `output` | Poisoned flag; the service process's stdout and stderr tails (64 KiB each). |

`start` options: `imageVersion`, `previewOrigin`, `originMode` (`single` · `separate`),
`imageBase` (`/host/image/`), `network`, `photoSearch`, `replay`, `onEvent`, `onPreviewRouted`, and harness-only
`measurement`, `boundaryMode`, `driver` and `workspaceFiles`. `replay` is a replay file's value,
written as JSON to `/workspace/.karst/state/replay.json` before the service process starts;
`/workspace` is memory, so every start that replays passes it again (see Pi binding, Replays). `onPreviewRouted({ previewUrl, createIframe })` is
called once, when the preview route is first registered, while `start` is still pending; not after
a stop, an exit or a failure of that start. `onEvent` receives `stage` (`image-loaded`, `image-mounted`,
`process-spawned`), `stdout`, `stderr`, `exit`, `ready`, `diagnostic`, `teardown-failed` and the
runtime's registry and preview events.

### Filesystem

One browser-node `NodeVfs` per run, shared by every Worker; synchronous `fs` reaches it over
shared memory, so the page must be cross-origin isolated. An answer larger than the 4 MiB shared
region crosses in chunks: the page writes the next chunk, and the Worker takes it, only once the
shared state shows the other side moved, never on a wake alone, since a wake can arrive after
the state change it announces was already acted on. Every mount is made before the first
Worker attaches; a later `mount` throws `ERR_BROWSER_NODE_LATE_MOUNT`.

| Mount | Backing |
|---|---|
| `/runtime` | The image, read-only; image bytes are shared by reference. An in-place module's file holds its lowered text. |
| `/workspace` | Memory: the image's `starter/` tree less `node_modules`, then the recorded starter's bundle. `karst.config.json` is read-only. |
| `/workspace/node_modules` | Installed packages (below). |
| `/workspace/.karst/outcomes`, `.../state/conversations`, `.../state/library-extensions`, `.../state/secrets` | Storage-backed folders. |
| `/home/karstbox` | Memory; `/home/karstbox/.pi` is a storage-backed folder. |
| `/.browser-runtime` | Read-only: `boot.cjs`, its `boot.json`, `late-starter/node_modules` (the image's packages). |
| `/tmp` | browser-node's memory mount. |

Runtime-written modules (generated schema modules, executor bundles) load through the requesting
Worker's module route `/host/image-v/fs/<page>/<thread>/<kind>/<path>`, relayed by the image Service
Worker and lowered on first request: specifiers, dynamic `import` keywords and `import.meta` are
replaced and lines are kept.

### Storage-backed folders

`KARSTBOX_HOST_FOLDERS` (`host-folders.js`), under the OPFS root `host-karstbox-folders`:

| Mount | Folder | Reset keeps |
|---|---|---|
| `/home/karstbox/.pi` | `pi` | `host-karstbox/{auth,karst-keys,settings,agent-provider,classifier}.json` |
| `/workspace/.karst/outcomes` | `outcomes` | nothing |
| `/workspace/.karst/state/conversations` | `conversations` | nothing |
| `/workspace/node_modules` | `node-modules` | nothing |
| `/workspace/.karst/state/library-extensions` | `library-extensions` | nothing |
| `/workspace/.karst/state/secrets` | `secrets` | nothing |

Each folder is one OPFS directory: `namespace.log` (a header line, then one JSON namespace record
per line) and `data-<id>` files, plus `packs/` for `node-modules`. Its writer holds the Web Lock
`karst/folder/host-karstbox-folders/<name>`. The page's provider forwards reads and changes
to the folder Worker (`folders-worker.js`), which runs them one at a time and answers after the
OPFS commit. The page answers `stat` and `readdir` from its copy of each folder's namespace
index: the Worker sends the index when the folders open and, with every answer to a change
(failed ones included), the entries that change committed; the page applies them on that answer
only. A Worker failure, or a storage failure that breaks a folder, makes every later call on it
answer EIO, from the index too; the call that broke the folder answers EIO as well, even when its
own change reached storage. Reset and the folder listing run a Worker of the same script.
Pi's profile directory is `/home/karstbox/.pi/host-karstbox`.

### Installed packages

`/workspace/node_modules` is served by `nodeModulesProvider` (`node-modules.js`) from three sides:

- **Held locations** are served read-only from the image's `starter/node_modules`: lock entries
  whose location, version, `resolved` and `integrity` equal the image starter lock's.
- **Packs** hold each other installed lock location as one file
  `node_modules/.karst-packs/<encodeURIComponent(location)>`: `u32be header length · JSON
  { files: [[path, size]…], mtime } · bytes` (`encodeBrowserRuntimePack`). Listings and stats come from
  the header; a read takes the file's byte range. Bundled dependencies under a package's own
  `node_modules` are ordinary files.
- **The folder's own files**: the install record, dot entries and bundled files.

The mount keeps the bytes it read from packs and from the folder, at most 64 MiB, least recently
read dropped first, and each pack's header; a change through the mount drops the bytes and header
of what it changed, failed or not. Kept bytes and headers answer EIO once the folder Worker failed,
and the folder's kept bytes once the folder broke.

The install record `node_modules/.karst-install.json` (`karst.node-modules-install.v1`) holds
`image`, `held`, `lockfile` (null while an install runs, with `from` and `to`) and `install`, a
fresh id per completed install. The load set `node_modules/.karst-load-set.json`
(`karst.node-modules-load-set.v1`) holds each probed path's kind, each module text read and each
module's real path, stamped with the install record's exact bytes.

### Browser durable stores

| Store | OPFS name | Writer lock | Commit boundary |
|---|---|---|---|
| Accepted history | `.host-accepted-history-<32 hex>` (sqlite-wasm `opfs-sahpool` pool) | `karst/accepted-history/<32 hex>` | The SQLite commit under `locking_mode=EXCLUSIVE`, `journal_mode=WAL` and `synchronous=NORMAL`, which appends its frames to `history.sqlite-wal` and flushes nothing ([Accepted history](accepted-history.md)). |
| PGlite | `.karst-pglite-<32 hex>` (`opfs-ahp`) | `karst/pglite/<32 hex>` | The Worker syncs the VFS after every statement and before answering a COMMIT; data files are never flushed (see Limits). |
| PGlite registry | IndexedDB `karst_browser_pglite_registry_v1` | — | One IndexedDB transaction, on launch and stop. |
| SQLite | `.karst-sqlite-<32 hex>` (sqlite-wasm `opfs-sahpool` pool) | `karst/sqlite/<32 hex>` | The SQLite commit under `locking_mode=EXCLUSIVE`, `journal_mode=WAL` and `synchronous=NORMAL`: the Worker answers after `COMMIT` returned, which wrote the commit frame and flushed nothing. |
| SQLite registry | IndexedDB `karst_browser_sqlite_registry_v1` | — | One IndexedDB transaction before the first open, and one when the first open has succeeded. |
| Accounts | `.karst-accounts-<32 hex>` (sqlite-wasm `opfs-sahpool` pool), with auth enabled ([Accounts](accounts.md#store)) | `karst/accounts/<32 hex>` | The SQLite commit, in the default rollback journal. |
| Guest cookies | IndexedDB `karst_guest_cookies_v1` on the page origin: the preview forwarder's cookies that have an expiry ([Origins and paths](#origins-and-paths)) | — | One IndexedDB transaction per answer that changed one, before the answer's headers leave. |
| Folders | `host-karstbox-folders/<name>` | `karst/folder/…/<name>` | Each operation, before it returns. |
| Guest cache | Cache Storage `karst-preview-guest-<format>-<digest>` on the preview origin ([Origins and paths](#origins-and-paths)); Reset deletes it in single mode only | — | None: content-addressed answers; a lost write only loses the saving. |
| Reset marker | `.host-karstbox-reset-pending` at the OPFS root | — | Created before Reset's first deletion. |
| Project record | `host-karstbox-project.json` at the OPFS root: `{"schema":"karst.browser-project.v2","starter":"<name>"}`, plus `"replay":"<name>"` after a replay load (in place: once the service answered `loaded`) | — | A writable stream replaces the file whole on close, before the start that seeds history from that starter. |

The history and account suffixes are the first 32 hex digits of SHA-256 of the history root's and the auth
state directory's guest paths; the
PGlite and SQLite suffixes are random ids minted when the store is created and kept in the store's registry. Page-level
names: the runtime lock `host-karstbox-runtime`, the hand-off channel `host-karstbox`,
the telemetry preference `host-karstbox-telemetry` (localStorage). The mutation lease is the
process lock `karst/mutation-lease/<root>`. It and the history writer lock wait up to 6 s for a
holder before they refuse (KST_MUTATION_LEASE_UNAVAILABLE, KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT): Chrome keeps a terminated Worker's locks 2-4 s, and
a service restarted in its process after its authoring thread died finds them held that long.

The SQLite store has one owner for the service process's whole life, because the pool keeps every access handle: a
dedicated Worker of serving's (`sqlite-worker.ts`; [Data](data.md#application-database) says what runs in it). It takes
`karst/sqlite/<32 hex>` without waiting, installs the pool with room for 8 files (the store uses two, the database and its
WAL), and opens `/data.sqlite`. A held store, meaning the lock or an access handle another context still holds, is
tried 26 times, 200 ms apart, then refuses KST_BROWSER_RUNTIME_DATABASE_LOCKED: Chrome holds the lock of a terminated Worker inside a long statement
or `Atomics.wait` 2 s more, and 4 s more when its parent sits in `Atomics.wait` too. The registry record holds `{projectInstanceId, storeName,
retained}`. It is written before the first open, with an id minted for the store and never the per-boot
`project-instance.json`'s, and `retained` is set once the first open succeeded; a retained store whose pool has no database
refuses KST_SQLITE_FILE_REFUSED `absent`. Serving opens either store (SQLite or PGlite) only on authoring's request, made after authoring
verified its lease, and closes the Worker on authoring's request at project stop, or at its own close, without a lease
check since it only releases the store it holds, when authoring opened it and did not stop it (it rolls back a held transaction, closes
the connection and frees every handle before the lock) and leaves it to end with the process, or until the next open of the
store in that process, by any later service, terminates it. A refused close terminates the Worker and fails the stop
(`runtime-unproved`). A Worker that does not answer the close within the bound is terminated and the stop succeeds: a statement
that outlasts the bound is not a failed store, and the reopen drops what the terminate cut from the WAL, none of it acknowledged. After
a Worker or frame server failure the store's Worker is terminated and the next use opens a fresh Worker from the pool.

### Starter bundles

A starter bundle (`ensureStarterBundle`, `starter-bundles.ts`) is built per image and starter
outside the image under `<IMAGE_ROOT>/starters/<version>/<name>-<hex>/`:

- `bundle.json` (`StarterBundle`): `revision` (6), `name`, `title` and `description` (the
  starter's `starter.json`; neither is content), `contentHash`, `imageVersion`, and `files`
  (`{ path, sha256 }` in path order);
- `karst.config.json`: the image starter's configuration with the starter's `routing` and
  `execution` (`withStarterConfiguration`), under which the history is compiled;
- `package.json` and `package-lock.json`, only for a starter that declares packages: the image
  starter's manifest with them added (`withStarterManifest`) and the lock the release resolves for
  it from the image starter's. Before compiling, the producer's `--install-packages` step, the only
  one with network, resolves that lock in a hard-linked copy of the image's starter and installs
  every entry the image's lock does not record identically, writing each file anew so the image's
  tree is unchanged; the copy is the compile's `/workspace`. The seed head's dependency files are
  these two, so the launch installs that lock frozen ([Installed packages](#installed-packages)).
  The starter's transitive versions are resolved when the bundle is built, so two builds under the
  same key may hold different locks; every launch from one bundle installs the same lock;
- `opening.json`: the opening (`karst.opening.v4`, assets included, [Project](project.md));
- `history.sqlite.zst`: the admitted seed history, zstd level 12. The producer writes its rows raw
  ([Accepted history: Physical store](accepted-history.md#physical-store)): the browser reads no
  zstd row.

A start writes these files at their `/workspace` paths (`STARTER_BUNDLE_FILES`, `browser-layout.js`)
over the image's project tree, the `--no-native-filesystem` template with no starter. Its project state then matches
`karst create --no-native-filesystem` of the starter, configuration included, except `.karst/starter.json`: the
opening names the starter instead ([Accepted history](accepted-history.md), [catalog](catalog.md#filling)).

The release's starter producer compiles, gates and retains the starter's serving closure into a
history whose store identity is the starter lineage, without launching the application. It then
writes the accepted revision's [analysis snapshot](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot)
with its server-analysis frame and refuses the build unless the stored snapshot binds the accepted
derivation context and holds the normalization and the frame, naming the missing part, so a first visit restores the
starter as a restart does instead of normalizing and checking it before serving. The
builder refuses a compiler that changes or removes any `.karst` file or writes one other than
new ecosystem material or a library extension build, which it drops: bundles carry neither, each
session recomputes its candidates, and a starter package's extension is rebuilt on a cache miss. A
starter whose `starter.json` lacks a title or a description has no bundle. An existing bundle is
reused when its `revision`, `name`, `title`, `description`, `contentHash` and `imageVersion` equal
the current ones and every listed file has its recorded SHA-256. A rebuild from the checkout's
starters deletes every other image's `starters/<version>/` directory and this starter's bundles of
other content; a build from another starters folder (a test's variant of a starter) deletes only a
broken bundle of its own content, so it never takes away a bundle a running server serves.
`ensureStarterBundles` builds every offered starter, then throws naming each one whose build
failed. The server serves each bundle it was given by starter name (`startOrigins`'
`starterBundles`) at `/host/image/<version>/starter-bundle/<name>/`, revalidated; another name
answers 404.

### Network

The runtime `fetch` (`createRuntimeFetch`, `fetch.js`) is installed in every process and thread
before program code. It routes by URL:

| Request | Route |
|---|---|
| `http:` to a loopback host | This runtime's serving at that port (`http.connect`); none: `ECONNREFUSED`. A serving's redirect is the response: the request's `redirect` mode is not applied. |
| Loopback host, any other scheme | Refused `ECONNREFUSED`. |
| `https:` to a relay-routed host | browser-node's `fetch` over the page's relay (below); no relay: `ENETUNREACH` `guest-network-unavailable`. |
| `https:` relay-routed host with a trailing dot | Refused `EACCES`. |
| Other `http:`/`https:` | The page's `fetch`: `credentials: "omit"`, `cache: "no-store"`, under the page's CSP. A rejected browser `fetch` is the cause `page-fetch-failed`, naming the CSP, CORS and (under `redirect: "error"`) redirect refusals. |

Boot also builds a relay-routed `fetch` (`relayEveryHost`) and puts it on the realm's layer as
`relayFetch`; the browser platform serves it as `HostNetworkFacts.relayFetch`. It sends loopback as
above and every other `http:`/`https:` request over the relay; a trailing-dot host is refused
`EACCES`, and without a relay every non-loopback request is refused `ENETUNREACH`
`guest-network-unavailable`. No process's global `fetch` is it. A request over the relay without a
`User-Agent` goes with `user-agent: node`, as Node's `fetch` sends it: epoxy's default desktop Chrome
User-Agent gets 429 `rate_limit_error` from `platform.claude.com`.

Loopback hosts are 127.0.0.0/8, `localhost` and `*.localhost`, `[::1]`, IPv4-mapped 127.x, `0.0.0.0`
and `[::]` (`isLoopbackHost`). `GUEST_RELAY_HOSTS` (`guest-relay-hosts.js`) is the one host list for
the relay's admission and for routing; each name admits its subdomains. Of those, `api.anthropic.com`,
`api.openai.com`, `api.x.ai` and `openrouter.ai` stay on the page's `fetch`, with two exceptions that
take the relay. One is a subscription bearer: any on `api.anthropic.com`, a non-`sk-` one on
`api.openai.com`, a non-`xai-` one on `api.x.ai`. The other is a request to `/api/v1/messages` on
`openrouter.ai` (`RELAYED_PATHS`), whose browser preflight refuses Anthropic's headers. The page's `network` setting (`sandboxNetworkPolicy`) is absent or
`{ http?, wisp?: { url, hosts? } }` with at least one relay: `http` a same-origin path, `wisp.url` a
`wss:` or `ws:` URL without userinfo, query or fragment, and `hosts` (lowercase names, only with
`http`). browser-node's `NetworkService` on the page reads each `net.fetch` body whole, with no size
limit (an abort cancels the guest's upload), and sends the request one hop at a time
(`followRedirects`, `http-relay.ts`), each hop over the HTTP relay, except to a `wisp.hosts` host or
its subdomains, which takes WISP; without `http`, every hop takes WISP. epoxy follows no redirect.
Its pool hands out a kept-alive connection without checking it, so one the far side closed while
idle fails the next hop with `Hyper: channel closed`, before a byte was written. That hop, and no
other failure, is sent again, to the pool's next connection or a new one, at most 8 times (each
refusal drops one pooled connection). Node networking (`net`, `tls`, `http`/`https` clients) and
WebSockets go over WISP through the image's pinned epoxy, loaded at the first WISP connection; with
no `wisp` they refuse at once with `ERR_BROWSER_NODE_NETWORK_UNAVAILABLE`.

The HTTP relay (`src/node/host/http-relay.ts` on the page; `handleRelay` in `http-relay-handler.js`, which
karstbox's Worker serves only when deployed with it) takes each request as `POST <http>` with
`credentials: "omit"`, headers `x-karst-relay-url`, `x-karst-relay-method` and `x-karst-relay-headers` (the
guest's headers as JSON pairs), and the body read whole. It admits only `GUEST_RELAY_HOSTS` over `https:` on
port 443, without userinfo or a trailing dot, and only from its own origin; it drops hop-by-hop headers and
`accept-encoding`, sends with `redirect: "manual"`, and answers 200 with `x-karst-relay-status`,
`x-karst-relay-status-text` and `x-karst-relay-headers` (every upstream header but `content-encoding`,
`content-length` and hop-by-hop ones, `location` and `set-cookie` included), the upstream body streamed
through and its coding on the outer response. Its refusals are JSON `{ code, message }`: 403
`relay-host-refused` (the guest sees `EACCES`), 403 `relay-origin-refused`, 400 `relay-request-invalid`, 405
`relay-method-refused`, 502 `relay-upstream-failed`; a 429, from the rate rule in front of the relay, reaches
the guest as `relay-rate-limited`. The page applies the guest's redirect mode on either relay: `manual`
answers the 3xx, `error` refuses it (`redirect-refused`), `follow` sends each hop as a new request on its
host's relay, at most 20 (`redirect-limit`), with the fetch standard's method change and no `authorization`,
`cookie` or `proxy-authorization` across origins. Each upstream `set-cookie` is its own pair. An aborted guest
fetch aborts the relay request. The relay sees plaintext and logs no header or body.

The local launcher (`pnpm spawn:box`) runs a loopback WISP relay
(`wisp-relay.ts`) that admits `GUEST_RELAY_HOSTS`, as the generated hosted relay configuration does;
`--admit-any-host` opens it to every host, off by default, refused together with a hosted `--relay`.
`--http-relay` also serves the HTTP relay's handler at `/relay` on the page's origin and keeps
`chatgpt.com` on WISP. A host the WISP relay refuses closes its stream `0x48` (blocked) at once.

### Agent bash

The `bash` tool's interpreter, just-bash ([authoring surface](authoring-surface.md)), runs in the service process.

- **Delivery.** The `browser` release bundles just-bash's Node build into `karst/dist`
  (`lowerReleaseForBrowser` lowers its modules). The runner imports it on its first run
  (`agent-bash-runner.ts`), so no production entry evaluates it at start. The release replaces the
  packages only unused paths reach with a module that throws naming the package
  (`justBashUnshippedPlugin`, `assemble-release.mjs`): `node-liblzma` and `@mongodb-js/zstd`
  (`tar --xz`/`--zstd`), `run` (`js-exec`) and `sql.js` (`sqlite3`) in both variants, and
  `guarded-fetch` (just-bash's own network layer) in the `browser` variant. Its chunks import
  `node:` builtins browser-node provides; `node:zlib` members refuse with
  KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE, so `gzip`, `gunzip`, `zcat` and compressed `tar` fail in
  the service process. The chunks are boot packs, not a late group. A script runs on the service
  process's thread: the service process's other tool calls and the Helm routes it serves wait until
  the script ends. The hardened 30 s execution limit bounds that wait only between commands: one
  long synchronous command (a backtracking regular expression, a large `jq` evaluation) holds the
  service process until it returns, and the abort signal cannot fire meanwhile. This is accepted for
  disposable dogfood.
- **Network.** `agentBashFetchV1(network, fetch)` (`@karst/authoring-surface`) is the runner's
  `fetch` for the service process, over the service process's runtime `fetch` or, under
  `agent.networkRelay`, `HostNetworkFacts.relayFetch`. It enforces `agent.network` before the
  request reaches `fetch`: `"allowlist"` admits GET and HEAD to a URL under an `agent.networkAllow`
  prefix (just-bash's prefix matching) with `redirect: "error"`; `"full"` admits any URL and method,
  as native full access does, with `redirect: "follow"`, or `redirect: "error"` when `curl` does not
  follow (`--max-redirs 0`). A redirect the loopback route returns gets the same rules there:
  refused under `"allowlist"`; under `"full"` followed through `fetch` again (at most 20 hops or
  `--max-redirs`, just-bash's method and credential rules), or returned when not following. A
  refusal or failure is an error naming its cause; `curl` exits non-zero (7 for a denied URL, 3 for
  a refused method, 47 for too many redirects, 28 for a timeout, 1 for a failed request) and prints
  it, except under `-s` without `-S`. The service process's composition passes it as
  `ProtocolHost.agentFetch` (`runtime.ts` `browserAgentFetch`), so just-bash's own network layer,
  and with it the `guarded-fetch` stub, is never reached in the service process; the native host
  passes none. `browserAgentFetch` throws a `TypeError` at composition when the platform layer has
  no `relayFetch`, with or without `agent.networkRelay`; it is a host defect, not an agent-facing
  refusal. Under `agent.networkRelay` without a configured relay, `relayFetch` refuses every
  non-loopback request (`ENETUNREACH` `guest-network-unavailable`) and `curl` exits 1 with that
  cause. Both fetches route loopback as the table above does, so `curl http://127.0.0.1:<port>`
  reaches this runtime's own servings (the app server, Helm's routes) under `"full"`, and under
  `"allowlist"` when a prefix names that origin. Under `"full"` this is the exposure filed as
  HRD-409. A network with `denyPrivateRanges` wraps the fetch in
  `agentBashPrivateRangesDeniedFetchV1`, the same under either mode and either underlying fetch.
  Before sending it refuses (`curl` 7) a URL that is not `http:` or `https:` or whose host, as the
  URL parser normalizes it, is a private, loopback, link-local or reserved IPv4 or IPv6 address,
  IPv4 inside IPv6 (mapped, NAT64, 6to4), a single label, `localhost`, or under `.localhost`,
  `.local`, `.internal`, `.lan` or `.home.arpa`. It sends every request not following, so the page's
  `fetch` runs `redirect: "error"` and a request that redirects fails (`--max-redirs 0` included); a
  redirect the fetch returns as a response is refused unless the request does not follow. It cannot
  resolve a name: a public name that resolves to a private address is sent, and the browser's or the
  relay's resolver decides.
- **Load failure.** A failed import of just-bash (a chunk the image lacks or could not deliver)
  refuses as [Authoring surface](authoring-surface.md) states (`bash-interpreter-unavailable`). A
  module whose evaluation threw stays failed in that realm, so such a failure repeats until the
  service process restarts.

### Origins and headers

`headerTable` (`headers.ts`) fixes every host response. Single origin is the default: the
launcher, the project frame and the image share one origin. Separate mode moves the preview to its
own origin.

| Row | Headers |
|---|---|
| Sandbox (and app and preview in single mode) | COOP `same-origin`, COEP `require-corp`, CORP `cross-origin`; CSP `default-src 'none'; script-src 'self' blob: 'unsafe-eval'; worker-src 'self' blob:; connect-src 'self' https: <providers, wisp, telemetry not under https:>; frame-src 'self'` (separate: the preview origin)`; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com` (Google Fonts files for Helm's palettes). |
| App, separate mode (embedding tests) | COOP `same-origin`, COEP `require-corp`. |
| Preview, separate mode | COEP `require-corp`, CORP `cross-origin`. |
| `/host/oauth-return.html` | The sandbox row without COOP and COEP. |

Guest responses through the preview Service Worker carry COEP `credentialless`, or `require-corp` on WebKit. A release
library module (`/m/r/<file>`) is answered from the image's `release-library/` on the sandbox origin, where the launcher
view loads it, and the preview origin in separate mode, where the preview document does, with that origin's row,
`content-type: text/javascript; charset=utf-8` and `cache-control: public, max-age=31536000, immutable`; a name that is
not `b3-<hex>.js` or a missing file is 404. A shell asset (`/__karst/project/shell/<kind>/b3:<hex>`,
`BROWSER_SHELL_ASSET_ROOT`) is answered the same way from `shell-assets/project.<hex>.<extension>`, the extension
following the kind (`javascript` `.js`, `stylesheet` `.css`, `font` `.woff2`), with its media type. Image files under
the served version and these release files are immutable, with the version or content name as `ETag`; every other file
the host reads from disk (`web/`, the separate origin's preview host files, starter bundle files) carries an `ETag`
from its size and times and `cache-control: public, max-age=0, must-revalidate`. The host documents it writes inline
(`/host/preview/host.html`, the separate-mode sandbox and app documents) carry neither. A matching `If-None-Match` gets
304. JavaScript, JSON, Wasm, HTML and CSS files are gzip-coded for a client that accepts gzip and packs are zstd-coded
for one that accepts zstd; each coding has its own `ETag` (suffix `-gzip`, `-zstd`), and every answer for such a file,
304 included, sends `vary: accept-encoding`. Host paths (`isBrowserHostPath`, `browser-layout.js`) are the one root
`BROWSER_HOST_ROOT`, `/host`, and everything beneath it: the files of `web/` directly, then `b/`, `image/`, `image-v/`,
`preview/` and `image.json`; `web/index.html` repeats the root as a literal.

The launcher page is one page build (`pageSite`, `origins.ts`): its modules and stylesheet (`web/` less the host
documents, TypeScript and `launch.js`, plus the host assets and `@noble/hashes`) and its configuration, under
`/host/b/<build>/`, where `<build>` (`pageBuild`) is 32 hex digits of SHA-256 over their names and bytes and the
configuration. The launcher document (`/host/index.html`, served at every top-level guest navigation) is
`web/index.html` naming that path in `data-page-base` and its stylesheet and preload links, with a canonical link
and `og:url` naming its origin's root and `og:image` naming its preview image, `web/og-image.png` (1200x630, the
Karst mark above the wordmark on white), served at the stable `/host/og-image.png` (`withCanonical`): its title, description and Open Graph tags are karstbox's,
and it is indexed, while the other host documents (terms, privacy, OAuth return) carry `noindex`. When the configuration's
`imageVersion` names the served image, the document also preloads that image's launcher view
(`pageViewPreloadLinks`): `modulepreload fetchpriority=low` for `<imageBase><imageVersion>/host/page-view.js` and its modules (so they do
not queue the page's own modules and `config.json`),
`preload as=style` for its stylesheets (not applied until the view links them), and `preload as=font crossorigin`
for its font, so these loads start with the document instead of after `config.json` and each import level. Its one script,
`/host/launch.js`, imports nothing and reads only `data-page-base`: it loads `page.js` of that build, which reads
`config.json` beside it. The page's preview host registers its image's preview Service Worker, scope `/`, at
`/host/image/<version>/host/preview/service-worker.js` (`Service-Worker-Allowed: /`), replacing another script's; only
the separate preview origin uses fixed `/host/preview/` paths. So the origin's preview worker is the configured image's,
or the start fails as for an image file that did not load. Page build files are `immutable` (the origin server's `ETag`
is the build); that server serves only the build its latest launcher document named, reading `web/` again for each.
`launch.js`, `page.css`, `oauth-return.js` and the other host documents stay directly under `/host/`.

`staticSite` (`origins.ts`) lists what single mode serves as files for a static host: the launcher document and its page
build, the other host documents with what they load, the image's `boot.json`, packs, `host/` files, `FZSTD_PATH` and
`FFLATE_PATH`, release modules, shell assets, starter bundles and image discovery, plus a
Cloudflare `_headers` file generated from the row and this section's per-path headers. Packs carry `content-encoding: zstd` for every client; gzip is not carried.
`routeSiteRequest` (`site-worker.ts`) is that host's Worker script: `/relay` goes to the relay handler, `/host/photos/*`
to the [photo route](#photo-route), a host path
requested as an iframe document is refused as above (403), any other host path is the asset or its 404, a top-level
navigation elsewhere gets `/host/index.html`, as does a GET or HEAD without `sec-fetch-dest` (a crawler or a link
preview bot) whose last path segment names no file, a guest frame navigation gets a 404 document named by
`BROWSER_UNROUTED_FRAME_MARKER`, and any other miss is 404 where the origin server answers `route-unavailable`. The
preview Service Worker answers every guest frame navigation, so one reaching the Worker bypassed it: Firefox skips the
worker for every load of a force-reloaded page. On that document the page reloads once per minute
(`unroutedFrameReload`), and the normal reload routes the frame again. An assets answer of 400 or above gets `cache-control: no-store` and no ETag in place of what
`_headers` matched by path, so a miss under the image's prefix is never `immutable`; a 304 keeps its caching.

### Photo route

`photoRoute` (`photo-route.ts`) is the karstbox Worker's `POST /host/photos/*`, which calls Unsplash for the agent's
[photo tools](project.md#photo-search) with the Worker secret `UNSPLASH_ACCESS_KEY`. Without the secret every
path under `/host/photos/` is 404. It refuses, as `{refused}` and in this order: another method (405 `method`), an
`Origin` that is not its own (403 `origin`; a script outside a browser can forge it), an unknown operation (404
`operation`) and a malformed body (400 `request`).

| Operation | Body | Answer |
|---|---|---|
| `` (empty) | | 204: the site has photo search. No Unsplash call |
| `search` | `{query, count}`: 1–200 characters, 1–10 | `{photos}` (`FoundPhoto`) |
| `download` | `{download}`: a photo's `download_location`, with no query parameter but `ixid` | `{tracked: true}` |

Each `search` and `download` is first counted by one Durable Object (`PhotoCallLimit`, binding `PHOTO_CALLS`): at most 50
calls in any rolling 60 minutes for the site (429 `hourly-limit`) and 20 for one visitor address (429 `visitor-limit`),
which it stores as a keyed digest. A counter that fails or answers anything else refuses 503 `counter-unavailable`, and
nothing is sent to Unsplash. Unsplash's `x-ratelimit-remaining` is not read: a cached answer repeats it. Its 429, or a 403
that names the rate limit, answers 429 `provider-limit`; a 401 or other 403, 502 `key-rejected`; anything else, 502
`unavailable`. No answer carries the key or an upstream body, and the route logs nothing.

A page configuration with `photoSearch: true` (`build-site.mjs` writes it; absent elsewhere) makes each `start` ask the
route beside the image load, for at most 3 s; the service process's launch waits for the answer. On 204 that process
gets `KARST_BROWSER_PHOTO_SEARCH`. It reaches the route through the `photos` broker op (`photos.js`): its own `fetch` is
refused the page's origin. The page refuses the op `EACCES` for every process but pid 1.

That check does not protect the route. Code on the page's origin can call it directly, the project's client code
included in single-origin mode (the preview Service Worker leaves host paths to the network), and a `search` answer
holds image URLs, so such a caller gets URLs without a tracking call. The caps bound what it can spend.

### Pi binding

`createBrowserHelmLaunch` (`browser-helm-launch.ts`) is the service process's lazy Pi binding:

- **Pi Worker.** Pi runs in the Pi Worker, as natively (`pi-worker-host.ts`, `pi-worker.ts`,
  [Helm](helm.md)): one guest thread of the service process holds every conversation as a Pi SDK
  session and runs the service's own Pi calls (settings, models, logins, the classifier, the
  conversation list); the service process loads no Pi. Its entry is the release module
  `dist/pi-worker.js`, lowered at image build, which imports Pi's library from the image's rebuilt
  bundle (`dist/bundle/index.js` under `/workspace/node_modules`) and Karst's extension
  (`dist/karst-mcp.js`) as an inline factory. The service installs the `agent` late group before
  the Worker starts: a Pi call or a Helm hold awaits the install (`browser-pi-worker-platform.ts`), and a session
  start awaits `installPi` before it attaches and spawns, whose spawn refuses until that install
  finished. Its environment blanks every provider credential variable, carries the three profile variables, `HOME=/home/karstbox`, `PI_CODING_AGENT_DIR` (Pi's profile directory),
  `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1` and
  `KARST_PI_PRESENTATION_PROFILE=direct`; a Pi call starts the Worker with the same environment a
  conversation does, so both share it. Pi is not probed.
- **Agent socket.** Karst's extension runs the agent MCP proxy in the Pi Worker
  (`InProcessAgentMcpProxyTransport`, `agent-mcp-proxy.ts`): it reads the launch's
  `mcp-client.json` under the image profile's file modes and connects to the service process's
  agent socket over a broker channel.
- **Model bridge.** A fetch handler on guest loopback port 47821. `/p/<provider>/<path>` forwards
  to `BROWSER_MODEL_ROUTES` (`anthropic`, `google`, `openrouter`, `xai`), each the `baseUrl` Pi's
  `models.json` sets; other providers keep their built-in base URL. It adds no credential. An
  `x-api-key` on `anthropic` and an `xai-` bearer or none on `xai` take the page's `fetch`, another
  bearer on either the runtime `fetch` over the relay; any other shape there is refused. On
  `openrouter` a request to `/api/v1/messages` (the Anthropic format) takes the runtime `fetch` over
  the relay, and without a relay is refused (KST_MODEL_ROUTE_NOT_FOUND `model-needs-guest-network`);
  every other request takes the page's `fetch`.
- **Replays.** `POST /p/replay/responses` is answered on the bridge itself, ahead of the provider
  routes, from the replay the service's replay slot serves at that request (`ProjectReplaySlot`,
  `replay-route.ts` over the replay core `replay-responses.ts`); it forwards nothing. The start opens
  the project's replay file (`.karst/state/replay.json`) into the slot, and logs its fault to
  stderr; `load(file)`, one at a time, renames a written temporary file over that file and replaces
  the whole served replay (a new conversation binding, `checkedThrough` and stop). It closes the old
  one, which stops it: a request it held or answers later gets the stop line (a held save, or an
  answer paused then, `response.failed` `replay_stopped`), a command 409 `project-replay-closed`.
  While the slot serves none (no file, or one that fails its check) the request is refused
  KST_MODEL_ROUTE_NOT_FOUND `no-replay` (the check's fault as its message). `POST /p/replay/result`
  answers a scripted photo call with its recorded result, or refuses `no-replay-result` naming why there is none
  ([Project: Photo search](project.md#photo-search)); any other `/p/replay` path is `unknown-route`.
  Each answer is a Responses SSE stream; one that sends nothing for 15 s (paused or held) gets a
  `: keepalive` comment, so Pi's 300 s body timeout never ends a held answer. Each answered request appends one row to
  `.karst/logs/replay.ndjson`: its placement (`scripted`, `continuation`, `foreign`, `past-end`,
  `unplaced`, `unresolved`), `stopped` when it got the stop line, mismatch and retry, each served
  call's stream-start and arguments-done times, `aborted`, and the holds it waited on. The replay
  plays in the first conversation whose request reaches it (`x-client-request-id`, Pi's session
  id; a request without it binds nothing): another conversation's request, or one naming none,
  gets the stop line, unheld, its row a mismatch naming it and no `stopped`. A hold also
  appends a row as it starts (`{number, kind, turn, position, held}`), so a request still held shows
  in the log. The file's `until` and `holdBefore` must name calls the replay serves (not dropped or
  unreplayable); its `speed` may be any positive number, a control command's at most 16. karstbox's
  launch always carries the route's base URL, so the Pi Worker (each conversation's runtime)
  registers the `karst-replay` provider (`replay-provider.ts`): api `openai-responses`, that base
  URL, the one model `replay`, key `replay-loopback`. The service's model runtime
  (`createPiModelRuntime`, Settings' model list) registers it, and the session's model list and
  `set_model` admit its model, only while the slot serves a replay (`replayServed`). The native
  service serves the same handler on its own listener on `127.0.0.1:0` (`startReplayListener`),
  which, with the launch's base URL, exists only when the start found a file. Helm drives the
  replay over `/__karst/project/replay` ([Helm: Browser routes](helm.md#browser-routes)).
- **Karst keys.** The `karst` provider (Karst keys on OpenRouter, `karst-provider-config.ts`) is not
  bridged. Its models are Pi's static `openrouter` catalog entries, named without OpenRouter's
  vendor prefix ("GPT-6.1 Terra", not "OpenAI: GPT-6.1 Terra"), their output tokens capped at 32,000
  (`KARST_MAX_OUTPUT_TOKENS`; OpenRouter refuses a request whose output cap the key cannot afford,
  which Helm re-runs under a lower cap: [Karst keys](helm.md#karst-keys)), at OpenRouter's own base
  URLs (`https://openrouter.ai/api/v1`, and `https://openrouter.ai/api` for `anthropic-messages`
  models), as outside karstbox, so pi-ai sends OpenRouter's headers (it recognizes OpenRouter by
  provider or by base URL). The guest's `fetch` sends chat completions and System One through the
  page and `/api/v1/messages` over the relay. The Pi Worker registers `karst` on each conversation's
  model runtime (`pi-worker.ts`) and the service's model runtime registers it too
  (`createPiModelRuntime`); in a `karst agent` launch, which runs Pi's own CLI, Karst's extension
  registers it.
- **Logins.** `KARSTBOX_LOGINS` (API keys for Anthropic, OpenAI, Google, OpenRouter, Karst (`karst`), xAI; OAuth
  for those but Google, `openai-codex`, `github-copilot`, `kimi-coding`, `meta`) and the
  classifier-only API keys (`typesafe`, `vercel-ai-gateway`, `opencode`, `cloudflare-workers-ai`).
  The policy also lists `karst-replay`'s API key so its model is admitted while a replay is served
  (`policyWithoutReplay` otherwise); Settings shows no
  `karst-replay` provider, so it is no login and never the default model.
  Every OAuth login but OpenRouter's needs the relay (`BROWSER_GUEST_NETWORK_LOGINS`). The provider
  policy (`admitsModel`) refuses the classifier-only providers' chat models. Without the relay it also
  refuses the `anthropic-messages` models of `openrouter` and `karst` (`withoutNodeEgress.models`),
  since their requests go over the relay. `loginChoices` answers Pi's
  Claude Pro/Max method select with copy code, unshown: Pi's browser login returns to a loopback
  callback no tab reaches.
- **Preferences.** The last model selection and classifier settings live under Pi's profile
  directory, so they survive visits and Reset.

### Page

The page build's `config.json` (`parseKarstboxConfig`, `lifecycle.js`): `imageVersion`, `previewOrigin`,
`originMode`, `imageBase` (`/host/image/`), optional `runtimeUrl` (a canonical `https:` URL of the release's
runtime-only archive: an export then depends on it there instead of embedding it), optional `network`,
`projectName` (`karst`), `debug`, `starters` (`{ name, title, description }`, non-empty, in name order, each
name once), `defaultStarter`, optional `forceStarter`, optional `sourceCommit` (the deploy's git commit,
which a backup names) and optional `replays` (`{ name, title, description, starter, turns, model, file, logo? }`,
each name once; `file` a `.json` path beneath `/host/replays/`, `BROWSER_REPLAY_ROOT`, and `logo` an `.svg` path
there). The parser refuses a `defaultStarter`,
`forceStarter` or replay `starter` that `starters` does not name. The karstbox build writes `replays`
(`deploy/karstbox/worker/build-site.mjs --replays DIR`, `replays.mjs`): it refuses the build when any scenario fails
the static checks (`checkScenario`; a `replay` head and `source.model`; a bare start of a starter the image offers;
no `envKeys`; no `unservable` or `unreplayable` call; no call no replay can answer, `heldCallFault`: a call that
waits for the person with no recorded `answer`, a `replied` result, an `await_program` with a minted `programId`, a
photo call with no recorded `result`; a confirmed row hold records `completed` and only the release replay catches one with no answer), when a
logo (`DIR/<name>.svg`, optional) fails `logoFaults` (at most 16 KiB, checked before decoding; strict UTF-8; no
`<!DOCTYPE`; an optional BOM, XML declaration and comments, then `<svg` with `xmlns="http://www.w3.org/2000/svg"`:
nothing more, since the card's `<img>` under the host CSP runs no script and loads nothing else), has no scenario or
is named `.svg` in another case, when the source commit
is not HEAD or `git status --porcelain` lists anything (the image is built from the working tree), when `karst
create --version` is not the release of the source commit, or when a scenario's `tools/replay run --service release
--stop-on-divergence --expect no-divergence --expect no-unscripted` fails, naming the scenario. With
`--skip-release-replays` (`deploy.mjs` passes it on) the build checks neither the installed release nor any replay
on it; its log names the scenarios left unchecked, and its summary line and the deploy's last line say the release
replays were skipped. Each file is served
unchanged at `/host/replays/<release version>/<name>-<sha256 hex of its bytes>.json`, the bytes a release replay
reads, and its logo likewise at `.../<name>-<sha256 hex>.svg` (`image/svg+xml`: Cloudflare's assets and the origin
server type it by extension): host paths, since the preview Service Worker sends every other path to the guest. A
person reads each logo before it is committed, as each curated scenario (karstbox replays D1). The local launcher's
`--replays DIR` runs the static checks only and serves the files beneath `/host/replays/local/`. The editor hears
`logo` as its URL on the page origin and refuses the report when the path resolves elsewhere (`karstbox-bridge.ts`).

Screens: `checking`, `phone`, `unsupported`, `choosing` (the offered starters, the default selected, and
Open; no opening shows it now), `switching` (Switch to the `?starter=` starter, Keep my project, Download full backup), `starting` (with stage), `running`, `other-tab`, `waiting`, `moved`, `unconfigured`, `failed`,
`stopped`, `reset-failed`, `resetting`, `backing-up`. `html[data-page-screen]` names the screen shown,
`data-page-code` its diagnostic's code and `data-page-cause` its cause's.

- **Look.** Every screen but `running` is Helm's look without card or top bar: the Karst mark
  (`@karst/catalog/karst-mark`), with a ghost GitHub link (`https://github.com/gnovotny/karst`) under it, and content
  in two columns centered as a pair, stacked under 640 px, mark on top; the static screen draws the same link. The
  mark rises in, then breathes, faster on a progress screen (the rate eases, `advanceBreath`; still under reduced
  motion). Content: a progress screen's steps (`checking`, then the start's stages; the current line is `#page-message`;
  `waiting`, `resetting` and `backing-up` have one step), else Helm's confirmation layout drawing `launcherScreen`'s
  answer (tone icon, `#page-title`, `#page-message`, Details, then the actions, primary last). Start fresh confirms in a
  dialog that says the deleted data cannot be recovered and Download full backup keeps a copy first.
- **Static screens.** `index.html` holds `checking` in static markup that `page.css` styles as the view in `DM Sans
  Fallback`, Arial fitted to DM Sans's metrics, since the static page cannot know DM Sans's URL. `page.js` shows
  `checking`, `phone`, `unsupported` and `unconfigured` there (`data-page-screen` picks steps or message), the mark
  (`#page-mark`) on the clock the view's mark continues (`markClock`), and the running project's frame.
- **The view.** Once the configuration is read, `page.js` imports `<imageBase><imageVersion>/host/page-view.js`
  ([Runtime image](#runtime-image)) and mounts it (`mountPageView`) while the runtime loads. The view is Solid on
  `karst/catalog` components, in the UI stylesheet ([Helm](helm.md)) and the shell stylesheet's font faces, which it
  links, and DM Sans, which it loads, before its first render, so the swap from the static screen changes only the
  content; its root `main#page-screen` carries `data-launcher`, and it shows Studio's look as Helm in the project frame
  would (`watchStoredHelmLook`, `@karst/catalog/helm-look`, which the view bundles): Studio's mode and palette from
  `localStorage`, following the application's last recorded look ([Helm](helm.md)), else the system's mode in the
  starter's values. `<html>` carries `data-helm-shell`, `data-helm-theme`, `data-kb-theme` for dark and
  `data-helm-palette`, set before the stylesheets link, and they follow another document's storage change and the system
  scheme. Separate origin mode shares no storage with the project frame, so the application's look is unknown there.
  The static screen shows the look's mode before the view: `launch.js` sets `data-helm-theme` when the mode is not the
  system's (`storedLookMode`), and `page.css` takes its `color-scheme` from it, else follows the system. `page.css` keeps its tokens in `@layer theme`, below
  the UI stylesheet. Until the view has mounted, every lifecycle screen but `running` shows, and reports in
  `data-page-screen`, as the static `checking`; from the next lifecycle screen after the mount, the view replaces the
  static markup and shows every lifecycle screen with the same element ids and `data-page-action` buttons. A progress
  line (`ShimmerText`, static `.shimmer`) has a light swept through `background-clip: text`, which a completed step
  keeps until its pass ends, and dots that brighten in turn (reduced motion: no light, still dots), read once with "…". At the swap `page.js` runs the spinner, the light and the dots from the
  document's time origin, so their motion continues. `page.js` keeps pacing, the data attributes, the preview frame and
  the actions; the view keeps the picker's choice and the Reset confirmation.
- **Resource monitor** (`resources.js`). While the project runs and the page is visible, one `measureUserAgentSpecificMemory()` is in flight. Its bytes go to each live guest's row by fragment, to `page`, `sqlite`,
  `pglite`, or `other`, summing to the total; an earlier generation's result is dropped, and each booted guest it names gets its process's figure ([Node layer](#node-layer)). A rejection makes every memory figure
  `unavailable` with the error's name and ends the calls until a reload; without the API (Firefox, Safari) every memory figure is `unsupported`. A `PressureObserver` on `cpu`, started at the first `running`, gives the machine level: `measuring` for its first 2 s, then `unavailable`
  when over 2 s old; without `PressureObserver` it is `unsupported`. A sample also carries the page's `jsHeapSizeLimit`. While the editor subscribes (`resources`), the page posts a sample every 2 s for `tab`, and for `footer` on a change or every 3 s;
  the editor's document load, a challenge or an invalidation unsubscribes. Only while `tab` is subscribed on a visible running page does each guest run a lateness probe (a native 50 ms timer outside the keepalive
  count, reporting its worst every 2 s); a `tab` row's `late` is `measuring`, the last report, or, over 2 s overdue, at least the silence minus 2,050 ms (`atLeast`); rows with no probe are `not-reported`.
- **View failure.** A view that cannot load, mount or show a state, or has not mounted within 60 s (`VIEW_DEADLINE_MS`,
  which a first visit's pack download shares), is KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID
  `page-view-unavailable`. A failed mount takes its stylesheet links out again; the static markup returns and shows
  `unconfigured` with "Couldn't load the page.", the coded message under Details and Reload, for every screen but
  `running`, whose frame still shows. The lifecycle runs on.

Editor bridge messages are plain objects `{ type: "host-karstbox", action, … }`. Editor to
page: `hello`, `ready`, `status`, `export` (optional `database`: `sqlite` · `postgres`; any other
value drops the message), `backup`, `reset`, `restart`, `accepted`, `telemetry`, `route`,
`delivered` (`outcome`: `installed` · `refused` · `held`), `switch` (`starter`), `replay` (`replay`, `backup`, `confirmed`),
`resources` (`subscribe`: `footer` · `tab` · `off`), `favicon` (`href`, an inline `data:image/svg+xml,` icon of at
most 16 KiB; accepted from the current frame on the preview origin before binding too, since it carries no
authority).
Page to editor: `hello-required`, `challenge`, `bound`, `persist-status`, `telemetry-status`,
`starters` (`starters`, the recorded `starter`), `replays` (the listed replays without `file`, and `replay`, the one
this start serves, or null), `export-status`, `backup-status`, `replay-status` (`failed` with `message`, `loaded` with
`replay`, `refused` with `reason` `edited`),
`restarted`, `reset-done` (`loginLost`, and `replay` after a replay load), `navigate`, `resources` (`sample`, a `ResourceSampleV1`). The editor's types are `client-runtime/src/karstbox-bridge.ts` ([Helm](helm.md)).

### Diagnostics

| Code | Meaning |
|---|---|
| KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID | Profile or image refusal: boot configuration, version, pack, the opening's seed history (`opening-history-missing` · `-unreadable` · `-mismatched`), a folder-sourced configuration (`folder-sourced`), a launcher view that could not load (`page-view-unavailable`), or a page build file that did not load after the tab's reloads (`page-unavailable`). |
| KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT | Accepted-history writer refusal (`writer-already-open` · `lock-unavailable` · `writer-lock-not-held`). |
| KST_BROWSER_RUNTIME_DATABASE_LOCKED | PGlite, SQLite or account store held by another Worker (`component`: `browser-pglite` · `browser-sqlite` · `browser-accounts`). |
| KST_BROWSER_RUNTIME_SUPERVISOR_FAILED | Supervisor cannot prove an isolated boot or teardown; Reset failed; the starter bundle is invalid (`starter-bundle-invalid`); the project record names a starter the image does not offer (`starter-unoffered`) or cannot be read (`starter-record-unreadable`). |
| KST_BROWSER_STORAGE_QUOTA_EXCEEDED | Browser storage quota refused a durable write. |
| KST_STORAGE_FOLDER_UNAVAILABLE | Storage-backed folder unavailable or its commit failed. |
| KST_BROWSER_FEATURE_MISSING | Support check failed (`cross-origin-isolation` · `shared-array-buffer` · `service-worker` · `opfs-sync-access-handle` · `storage-quota`). |
| KST_BROWSER_RUNTIME_IN_OTHER_TAB | Another tab holds the runtime. |
| KST_BROWSER_RUNTIME_STOPPED | Runtime stopped, not restarted (`repeated-exit` · `restart-failed` · `teardown-failed` · `site-updated`). |
| KST_HELM_SETTINGS_FAILED / KST_MODEL_ROUTE_CREDENTIAL_REFUSED | Helm configuration / model bridge refusals, including `guest-network-unavailable`. |
| KST_MODEL_ROUTE_NOT_FOUND / KST_MODEL_PROVIDER_UNREACHABLE | Model bridge: unknown route, a replay request while no replay is served (`no-replay`, also on the native replay listener), a replayed photo call's result the replay cannot give (`no-replay-result`), or OpenRouter's Anthropic format without a relay / provider unreachable. |
| KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY | A configuration edit: the browser runtime's configuration comes from the starter bundle. |
| KST_ROUTE_IN_HOST_NAMESPACE | Host-path claim at admission: [Preparation & admission](preparation-and-admission.md#admission-refusals). |
| KST_IFRAME_HOST_NAMESPACE_NAVIGATION | A project iframe navigated into a host namespace (`host-navigation`). |
| KST_GUEST_ROUTE_UNAVAILABLE | No live route serves a guest URL (`route-unavailable`). |
| KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE | The browser runtime cannot provide a module, member, import or process option. |
| KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED | Browser project with `pnpm-lock.yaml`. |

## Rules

### Boot and teardown

- The supervisor refuses to launch unless `crossOriginIsolated` is true, the previous runtime of
  this document closed, and the preview origin matches the origin mode. A preview origin that is
  not an exact `http:`/`https:` origin or does not fit `originMode` (`single`: the page's origin;
  `separate`: another one), an unknown `originMode`, an image without `browser/lowered.json`,
  `karst/dist/bin.js` or `starter/package-lock.json`, or a `readinessMs` outside 1–600,000 is
  KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `boot-invalid`.
- Launch order: fetch browser-node, the image's non-late packs (`boot.json` and packs at fetch priority `low`, so a
  first visit's tens of MB leave the connection to the launcher view's files), `boot.js` and the starter bundle
  together; publish the image to the image Service Worker; open the folders; mount the filesystem;
  write the bundle and harness overrides; start the service process. Every start writes the bundle again, because
  `/workspace` is memory.
- A browser project's `karst.config.json` comes from the starter bundle, or the harness's `workspaceFiles` override.
  The supervisor writes it past the filesystem; every filesystem change to it refuses EROFS (`configurationReadOnly`), and
  Helm's `set` and `replace` refuse KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY before reading it, because the next start would write it again. `status` still
  reads it, and Helm shows its rows read only. So drift stays `current`, and a same-process restart
  (`POST /__karst/project/restart`, which Helm's browser runtime channel does not send) reads the same bytes.
- `start` resolves only after the service process's readiness line and the preview route, within the image's
  `readinessMs` (240 s). A stop or exit that begins meanwhile wins: `start` never reports a
  runtime being torn down. The route registers at the service process's first `http-serve` on
  port 3000, before its open finishes, so `onPreviewRouted` comes before the readiness line.
- The service process's exit ends the runtime. Its exit result carries the last coded stderr line's code, read
  after up to 1 s of stderr drain.
- Teardown runs in `stop()`'s order. A failed teardown poisons the supervisor: no later `start` or
  export in this document; only a reload clears it.
- Once stopping, every launch and thread is refused with `EAGAIN` (KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `launch-failed` from
  the supervisor's own launches) and every `fetch` request with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED.

### Node layer

- An API, option or signal the layer cannot honor is refused on use with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE, never at import
  and never with a plausible value. `child_process.spawn` is the one child-process form: it runs
  only `node` (or the parent's own `argv[0]`) with an absolute script path. `exec`, `execFile`,
  `execSync`, `execFileSync`, `spawnSync` and `fork` refuse with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable`;
  no process has an IPC channel (`process.send`). `spawn`'s `shell`, `timeout`, `signal` and
  `detached` options, a stdio descriptor other than 0–2 (which mean `inherit`), a stdio mode other
  than `pipe`, `inherit` and `ignore`, and a stdio entry beyond index 2 other than `ignore` refuse
  with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `spawn-option-unavailable`. A child's `pid` is set when `spawn` returns; `close` follows
  `exit` once every piped output ended, and a coded failure reported with the exit is emitted as
  `error` first. A process's output outlives it: its stdout and stderr end only after the reader
  took every byte the process wrote, however slowly it reads. A listener that throws on a
  child's or Worker's `exit` or `error` is the parent's uncaught exception; the child still
  reaches `close`. The image ships no shell or native executable.
- `AsyncLocalStorage` context is carried through synchronous scopes, timers, `queueMicrotask` and
  `process.nextTick`, not across promise continuations or `await`. `run()` restores the previous
  value when its callback returns; `enterWith` sets a value with no restore. Karst passes request
  and render context explicitly; no Karst runtime code calls `enterWith`.
- `node:crypto` keeps digests and HMAC on `@noble/hashes`, digest-identical to native, plus
  randomness from the browser CSPRNG, `timingSafeEqual`, secret keys and the browser's own
  `crypto.subtle`. `crypto.argon2` (argon2d, argon2i, argon2id, with an optional secret) runs on
  hash-wasm's WebAssembly, compiled at its first call, and gives native's tags; `argon2Sync` and
  associated data refuse KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable`. Its other KDFs, asymmetric keys, signatures, ciphers, Diffie-Hellman/ECDH, X.509, KEM
  and MAC members are cut from the build and refuse KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `member-unavailable`. `@karst/crypto`
  stays the only BLAKE3 and canonical-id implementation.
- A process's event loop does not count MessagePorts or `Atomics.waitAsync`; listeners, servings,
  pending requests and ring waits hold it with a timer (`hold`). A pending WebAssembly compile,
  Web Crypto operation, or `arrayBuffer`/`blob`/`bytes`/`formData`/`json`/`text` read of a Blob,
  Response or Request holds it until it settles (`installPlatformRefs`), as Node's thread pool and
  handles do; a body read over the program's own stream holds it too, where Node counts only that
  stream's work.
- A `worker_threads` port has Node's manners: one from its `MessageChannel`, `parentPort`, and one
  that arrives in a message on any of them, before a listener sees that message. It is an
  `EventEmitter` whose listeners get the message's data; its first `message` listener holds the
  loop until it is removed, `unref()` is called, or the port closes or is transferred away. A
  `Worker` refuses a nonempty `transferList` (`ERR_BROWSER_NODE_WORKER_OPTION`), so ports cross
  by `postMessage`.
- A `.js` file whose extension and nearest package.json name no format compiles as CommonJS, as
  in Node; it is an ES module only when that compile throws module syntax, or an error only
  CommonJS throws and the source compiles as a strict async function body, Node's module compile
  (`module/compile.ts`). That body is looser than a module (top-level `return`, `new.target`, HTML
  comments, `await` as a nested name), so such a source fails as an ES module where Node reports
  the CommonJS error.
  A process entry other than `.mjs` starts as CommonJS and runs as the ES module entry when its
  package type or this detection makes it one, as in Node. `require` of an ES module throws
  `ERR_REQUIRE_ESM` naming the file, with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `require-esm`: the browser evaluates no ES
  module synchronously, where Node 26 returns its namespace.
- `process.memoryUsage()`, `.rss()`, `availableMemory()`, `resourceUsage().maxRSS`, `os.totalmem()`, `os.freemem()` and `v8.getHeapStatistics()` (`node:v8`'s one kept member) read the page's last push
  ([Page](#page)): `rss` the process's Workers, `heapUsed` the Worker's own (512 and 256 MiB before a push), `heapTotal` 512 MiB within `rss` and at least `heapUsed`, the heap limit at least `heapTotal`
  and `jsHeapSizeLimit`, `totalmem()` the device's (8 GiB if unknown) or `rss` if larger, so used/total fractions stay in 0 to 1. A push with an unknown key or `heapUsed` over `rss` is dropped.

### Module identity

- While no module hook is registered, a specifier that resolves to a lowered `/runtime/` file
  loads that file's lowered URL, so runtime code shares the image's module instances.
- While a hook is registered, an image file loads through the module route so the hook sees its
  imports, unless its lowered copy already ran in that Worker (reused) or it is in place (below). A
  copy that may have run otherwise is refused with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `second-module-instance`.
- An in-place module never loads from its bytes, which are lowered text. A from-bytes load of one,
  of its starter copy while the image holds the package, or of its late-starter copy is refused
  with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `lowered-in-place`, whatever the URL's query or fragment or the Worker's hooks,
  except a hooked plain load that reuses an instance that already ran. Browser-node asks the host
  (`setInstanceCheck(fn)`, `fn(path, reusable)`) before every from-bytes `file:` load. This includes
  permissive server code importing a raw path into `/runtime/karst/dist/`.
- A `/workspace/` file the image lowered from its starter (Pi's bundle) is not offered as a shared
  instance to runtime-written modules; loading its current bytes beside a running lowered copy is
  refused. Process entries start on the lowered copy while the image holds the package.

### Durability

- Nothing is acknowledged durable before the storage commit that holds it. A quota refusal is
  KST_BROWSER_STORAGE_QUOTA_EXCEEDED and the change is not accepted; any other storage failure is coded by its store. Opening a
  PGlite store is not part of the source change that needs it: a quota refusal there leaves that change
  accepted and holds its delivery with KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `runtime-unproved`, whose evidence carries the KST_BROWSER_STORAGE_QUOTA_EXCEEDED.
- Each durable writer holds an exclusive Web Lock for its store. Accepted history, PGlite and SQLite try
  their lock without waiting; a folder waits up to 3 s for a closing document's Worker.
- A folder change commits before it returns: a namespace change is appended to the journal and
  flushed; a whole-file write is written over the old bytes, cut to its length and flushed once;
  an append (`appendFile`) is written at the file's end and flushed once.
  A directory's `utimes` commits; a file's is refused ENOTSUP. Descriptor writes buffered in
  browser-node reach the folder as one whole-file write at `fsync` or `close`.
- A folder failure answers ENOSPC (KST_BROWSER_STORAGE_QUOTA_EXCEEDED) or EIO (KST_STORAGE_FOLDER_UNAVAILABLE). A volume whose storage and index
  may disagree answers EIO to every later call. A folder Worker that errors, reports a fatal
  failure or runs one operation longer than 20 s is terminated and every pending and later call
  answers EIO.
- PGlite's Worker refuses an open whose OPFS VFS logged an inconsistent tree or a torn journal
  (KST_RUNTIME_OPERATION_FAILED), or whose file is held (KST_BROWSER_RUNTIME_DATABASE_LOCKED); the service process makes up to 26 attempts on a held store, each a fresh Worker, 200 ms
  apart, at its lock probe and again at the open.
  The first failed OPFS operation of the store ends that Worker's answers; the service process reopens from OPFS.
- SQLite's Worker sets `locking_mode=EXCLUSIVE` before its first read, then the core sets `journal_mode=WAL` and
  `synchronous=NORMAL`. `opfs-sahpool` has no shared memory, so the WAL index lives in the connection's heap, which only
  exclusive locking allows: without it `journal_mode=WAL` answers the old mode, and a file left in WAL refuses to open
  (`SQLITE_CANTOPEN`). The Worker refuses a store whose journal mode reads back as another than `wal`, as KST_RUNTIME_OPERATION_FAILED. A
  new file switches to WAL there.
- A commit appends its pages to `/data.sqlite-wal` as frames and makes no flush. Only a checkpoint writes the database
  file, so it never holds an uncommitted byte. Every COMMIT is kept from checkpointing (`wal_autocheckpoint=0`); after
  the Worker answered a write transaction or a statement outside one, it queues one check behind it, and when the WAL
  then holds 500 frames (4 MiB of 8 KiB pages) it runs `wal_checkpoint(TRUNCATE)`: sync the WAL, copy every frame into
  the database, set its size, sync it, and truncate the WAL to nothing. A close checkpoints the whole WAL and deletes
  it. A Worker death, a tab close or a reload leaves each acknowledged commit, and an unacknowledged write wholly
  applied or wholly absent: the next open replays the WAL up to its last whole commit, and a cut checkpoint leaves the
  WAL to replay. An OS crash or power loss can drop the commits since the last checkpoint, never corrupting the file.
- Any failed OPFS operation of the SQLite store is fatal to its Worker: a read, write, truncate, size or flush that throws,
  a short write, a wasm trap, or a checkpoint that fails otherwise. The Worker reports it at once, refuses every statement already
  queued and every later one, commits included, and never closes, since a close would checkpoint, so the files stay the last
  known state. The service process terminates the Worker and reopens the pool, where the interrupted transaction is absent; a
  failed checkpoint follows its commit's answer, so that commit stands. A quota refusal is the same failure, coded KST_BROWSER_STORAGE_QUOTA_EXCEEDED;
  any other is KST_RUNTIME_OPERATION_FAILED `browser-sqlite`. A failed install keeps the pool's files, so it does not delete the store.
- Under the profile, accepted history commits in the service process before delivery
  ([Accepted history](accepted-history.md)).
- A boot delivers a pending head; with none, or when it fails, it serves the newest acknowledged record or the
  database's committed activation, built from accepted history.

### Installed packages

- Package files change only while the install record names an install in progress; otherwise
  every change under `node_modules` but to a dot entry refuses EROFS, and any write inside a held
  location refuses EROFS. A packed package changes only by its pack, written under a temporary
  name and moved into place; the installer removes a path's packs first (rimraf unlinks per file).
- Launch follows [Project](project.md)'s browser runtime launch (recover, rebase, refuse pnpm,
  install). Browser specifics: recovery reads the service process's own history, opened once with
  the pool locked and an empty pool seeded from the opening's history, and kept open through the
  install; the rebase source is the image's starter files with the image's lowered packages.
- An install compares against the record's lockfile; a stopped install compares against whichever
  end it is not installing; an absent record means the image's tree; another image's or an
  unreadable record means nothing is known and every non-held location installs, with strays
  removed. The record is written with `lockfile: null` before the first change and with the
  installed lockfile and a fresh `install` id after the last. An unchanged launch writes nothing:
  a record of this image whose lockfile equals the root's ends the install before either lock's
  rows are read. A launch parses the project lock and the image's starter lock once each and
  passes both parses to the install, which reads no lock again.
- Dependency changes run through the same install (`browserRuntimeDependencyInstaller`), writing
  packs into the folder.
- Each process records what its resolver learned under `node_modules` and writes the load set 500
  ms after the last new entry and at exit, merged with the file's entries for the same stamp. No
  set is used while the record is missing, names another image or an install in progress; a set
  with another stamp is ignored. Paths at or under held locations are never recorded. An entry is
  recorded only when nothing under `node_modules` changed while it was read.

### Starter opening

- Every start names a starter, the project record's, and the supervisor fetches that starter's
  `starter-bundle/<name>/bundle.json` and each bundle file revalidated (`cache: "no-cache"`).
  Every start needs a bundle: a missing manifest
  (any non-2xx answer, 404 included), a manifest of another starter, a bundle for another image, a file set other than
  `karst.config.json`, `opening.json`, `history.sqlite.zst` and optionally both of `package.json`
  and `package-lock.json`, a SHA-256 mismatch or a bad zstd frame refuses the start
  with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-bundle-invalid` before any Worker starts. The files become `/workspace/karst.config.json`,
  `/workspace/package.json`, `/workspace/package-lock.json`, `/workspace/.karst/opening.json` and
  `/workspace/.karst/opening-history.sqlite`.
- With empty accepted history and a configuration canonically equal to the image starter's with the
  opening's `routing` and `configuration`, the service process imports the seed under the history writer lock into an empty pool, refusing a non-empty history
  directory (KST_HISTORY_LOCATION_NOT_EMPTY, naming its entries). The seed must have SQLite header bytes 18 and 19 equal to 1
  (rollback mode), which the import sets, so the stored file equals it. After import, its `store_meta` session and WAL
  epoch must equal the starter lineage of the image and the opening's content hash; otherwise it is removed and the start
  refuses KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `opening-history-mismatched`. One writer open then switches it to
  WAL and closes, leaving a WAL-mode file and no `-wal`. A missing or unreadable seed refuses KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID.
- A project configured otherwise opens from the opening's files. The browser runtime never compiles a
  starter from files under that configuration.
- The opening file returns on every start and is ignored while history exists. A changed starter
  keeps the project: the start writes the new bundle's configuration over its history.
- Before a start the page reads the project record. A record naming a starter the configuration
  does not offer refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-unoffered`, and a record it cannot read, or one that is
  not exactly `{ schema, starter }` or `{ schema, starter, replay }` of that schema, refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-record-unreadable`:
  the `failed` screen shows with Reset, nothing starts, and no other starter opens in its place.

### Network

- No Node `net`/`http` emulation carries Karst's own traffic: channels, servings and the preview
  use the page registries. There is no TLS server and no outbound raw TCP except over the WISP relay.
- A process `fetch` never sends a relay-routed `https:` request through the page; an `http:` request
  to a relay host takes the page's `fetch`. The page's `fetch` refuses a scheme other than
  `http:`/`https:` and a `manual` redirect (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE), and a
  loopback host or the page's own origin (`ECONNREFUSED`).
- Every process's `fetch` and its classes are ordinary writable globals; a program may replace
  them, as in Node ([Decisions](#decisions)).
- Without a relay (`HostNetworkFacts.nodeEgress` false), the service process refuses, before any
  network access, the relay-only logins, the subscription-only providers' models, the
  `anthropic-messages` models of `openrouter` and `karst` (KST_HELM_SETTINGS_FAILED
  `guest-network-unavailable`), turns on a subscription credential (KST_MODEL_ROUTE_CREDENTIAL_REFUSED
  `guest-network-unavailable`) and OpenRouter's `/api/v1/messages` on the bridge (KST_MODEL_ROUTE_NOT_FOUND
  `model-needs-guest-network`); a guest `fetch` of `openrouter.ai/api/v1/messages` fails with `ENETUNREACH`
  `guest-network-unavailable`.
- The sandbox CSP admits every `https:` host always (the npm registry, and any `https:` tarball host the Karst installer
  fetches), and lists the provider, relay and telemetry origins `https:` does not admit (`ws:`, `wss:`, `http:`) only
  when configured.

### Origins and paths

- Authored routes and public assets that claim a browser host path are refused at admission
  ([Preparation & admission](preparation-and-admission.md#admission-refusals), KST_ROUTE_IN_HOST_NAMESPACE).
- The local origin server and the preview Service Worker answer a host path from the host, never
  with guest content. They refuse a project iframe navigating into a host namespace (KST_IFRAME_HOST_NAMESPACE_NAVIGATION
  `host-navigation`) or a guest URL no live route serves (KST_GUEST_ROUTE_UNAVAILABLE `route-unavailable`), and never
  substitute launcher HTML for a project document.
- Opening any top-level guest path starts the launcher at that route. The tab mirrors the frame's
  committed path, search and hash with `history.replaceState`; native iframe history supplies the
  entries. A replace of the project (Reset, a starter switch, a replay load, in place too) sets the address to `/`
  first.
- The preview Service Worker leaves a release library module (`/m/r/`, `BROWSER_RELEASE_MODULE_ROOT`) and a shell asset
  (`/__karst/project/shell/`, `BROWSER_SHELL_ASSET_ROOT`) to the network without `respondWith`, so the host answers it
  and the browser's HTTP cache and code cache keep it across documents; every other `/m/` request goes to the guest or
  the guest cache. It also leaves to the network every request carrying `x-karst-relay-url`, the HTTP relay's envelope,
  at any path: in single mode the page's relay requests come from a client it controls, and the guest serves no relay.
- **Guest cache.** The preview Service Worker keeps a guest answer in Cache Storage when the request is a GET, its URL
  names its bytes (a project module or interpreted unit `/m/b3-<hex>.js` or `.json`, the stylesheet
  `/__karst/stylesheet/<hex>`, the style index `/assets/style-index.v<n>.<hex>.json`), and the guest answered 200 with
  a `cache-control` naming `immutable` and none of `private`, `no-store` and `no-cache`. A later request for that URL
  gets the `match()` response itself, so Chrome can keep its code cache, without asking the guest and with or without a
  route. No answer on these paths depends on the caller: program client code travels in `/__karst/program/*` answers,
  and `/m/debug/`, which needs an author with auth on and is then `private, no-store`, is outside them. The stored
  answer is the guest's whole answer with the row the worker adds; its release headers name the release that first
  served it, which nothing reads on these paths. The cache is named `karst-preview-guest-<format>-<digest>`: the format
  (`GUEST_CACHE_FORMAT`) changes with what is kept or what a kept answer must hold, which renames the cache,
  and the digest is FNV-1a of the added header row, so a changed row misses. It names no image version, since a URL
  names the same bytes under every image. The worker opens the cache once per life, and that first open deletes every
  other `karst-preview-guest-` cache; after a Reset deletes the cache, the worker's handle still answers hits with the
  bytes their URLs name, and its writes are lost until the worker restarts. The worker counts entries with one `keys()`
  at its first write and then from its own writes; a write that takes the count past 1,024 deletes the oldest down to
  768 (`keys()` lists them in write order). A Cache Storage failure, a failed read, write or count included, only loses the saving.
- The preview Service Worker serves one guest route. A registration while its owner is a live
  client is refused; a gone owner's route is replaced. The route exists exactly while something
  serves port 3000. While requests are in flight on it, the worker checks its owner every 2 s
  (`OWNER_CHECK_MS`) and closes the route once the owner is gone, ending them with 502: Chrome holds
  a new worker version behind one with requests in flight even after `skipWaiting`, so a tab
  reloaded after a redeploy could not start.
- A worker Chrome stopped forgets its route. A request that finds no route (a browser's own request,
  or an outgoing page's) asks every launcher tab for it and continues as soon as a route exists; with
  none after 5 s it gets `route-unavailable`. A registration asks no tab, because a tab that cannot
  answer would hold it: the one-tab lock keeps other tabs from holding a route, and the page refuses
  a second server of its own.
- Every host HTML page declares an inline icon (a project document, the default favicon:
  [App color mode](styling.md#app-color-mode)), so Chrome sends the project's server no `/favicon.ico` request.
  The launcher's is the project shell's default icon (`DEFAULT_FAVICON_HREF`); a `favicon` message from the
  current preview frame replaces it, and the last one stays until the next.
- A synthetic guest response cannot set a cookie, and Fetch hides `Cookie` from the Service Worker,
  so the page's preview forwarder is the guest's cookie jar (`createCookieJar`, `src/preview-http.js`):
  it keeps each guest answer's `Set-Cookie` lines and strips them from what the Service Worker gets,
  and sends the cookies whose `Path` matches with each request, in place of request cookies of the
  same name. A cookie is dropped at its `Expires` or `Max-Age`, and at once when that is past;
  `Domain`, `Secure`, `HttpOnly` and `SameSite` are not read. Cookies with an expiry are stored in
  IndexedDB `karst_guest_cookies_v1` before the answer's headers leave, and a page reload reads them
  back; the others live as long as the page. A request waits until the stored cookies are read; a
  store that cannot be read or written fails the request. Frame code never receives a `Set-Cookie`
  or the jar's contents through the forwarder, but in single-origin mode it can open the jar's
  database (HRD-440). The gateway's `host-reload-<port>` marker and project auth's
  session are cookies of this jar. Exact reload selection is [Client delivery](client-delivery.md)'s.

### Admission under the profile

- The profile's authored `node:` rule (KST_NODE_BUILTIN_IMPORT) is
  [Authored dialect](dialect.md#modules-and-imports)'s; its Strada-only checker (KST_CONFIGURATION_INVALID `unsupported-type-checker`) and the checker's reading of
  installed `node_modules` through the shared filesystem are
  [Preparation & admission](preparation-and-admission.md#type-checking)'s.
- The client transform runs in the service process's thread, not a worker.
- Server modules publish under the `explicit-browser` invocation context mode
  ([Execution](execution.md#module-executor)), which is part of artifact and execution identity. The
  publisher rewrites only each module's function entries, exits and suspension points
  (`authoring/src/browser-invocation-context.ts`); every other statement and expression is emitted
  as written, so loops, `switch`, labels, binding patterns, parameter defaults, getters, classes and
  top-level `await` keep plain JavaScript's behavior, as do capability imports, callable identity
  and public arguments. Each call of a function, method, accessor or constructor opens a frame. At
  entry the frame takes the caller's request. When no request is current, an inline function passed
  where a timer, `queueMicrotask`, `process.nextTick`, `new Promise`, or `then`, `catch` or
  `finally` takes its callback takes the request of the call that scheduled it. A timer,
  `queueMicrotask`, `process`, `globalThis` or `Promise` counts only when the module binds no name
  like it, and an authored member named `catch` or `finally` refuses as `opaque-thenable-boundary`,
  as one named `then` does. Any other function runs with no request, so a capability read in it
  refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST and `getRequestEvent()` returns `undefined`, where
  Node would give it the request of whatever calls it. That covers every callback the engine calls
  from a job (a `FinalizationRegistry` cleanup, an `AbortSignal.timeout` listener, a
  `TransformStream` `transform`, a method `Array.fromAsync` calls after its first step). The source
  literal passed to `new ReadableStream` (when the module binds no `ReadableStream`) is wrapped so
  its `start`, `pull` and `cancel` run as the request that calls them, else the last request that
  did, starting with the constructing one, as Node's `AsyncLocalStorage` does. Both requests are
  fixed at entry, and the frame keeps its request until it returns. A frame also keeps an
  attribution: its request, else its enclosing frame's attribution. Every frame a throw leaves
  records its attribution against the thrown value, so the outermost frame it left wins. An authored
  throw nothing catches, including an event listener's that the target reports on a later tick, is
  reported as a floating error against that attribution, or against no request when there is none
  (module-load code), and the worker keeps serving; the attribution never selects a request. The
  frame puts the previous request back before each `await` and each `for await` step and when it
  returns or throws, and enters its request again after each resumption and at the start of each
  `catch` and `finally`. A parameter default, a default in a parameter pattern and an instance field
  initializer run in the calling or constructing request, so one that schedules such a callback runs
  as a frame of its own, and the callback belongs to that request; a scheduled callback created
  there inside a class expression's static part or a computed key in a parameter pattern refuses as
  `unsupported-function-form`. Before publishing, the publisher reparses the rewritten module and
  fails, as an internal error, when a frame's placement, fallback, attribution (the enclosing frame,
  `void 0` at module level) or lending flag (`1` only on a scheduled callback) departs from these
  rules. A resumption that finds a request still set throws `InvocationLeakError` and clears it. A
  generator, sync or async, refuses as `unsupported-function-form`: a sync caller resumes it with
  `next()`, so it has no single request. A `using` or `await using` declaration refuses the same
  way, since its disposal is a suspension the rewrite does not place. The package rules here govern
  `@solidjs/web`, `@solidjs/router`, `drizzle-orm` and `drizzle-orm/pg-core`; any other package import
  publishes unchecked: package code is not rewritten and reads no capability, so an authored callback
  it runs during the call keeps the caller's request, and one it runs later has none, where a
  capability read refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST (Node keeps the request that passed
  it). Destructuring a package
  import, a key named `then`, `catch`, `finally` or a scheduler, and a default holding a package
  import, a scheduler or a promise method refuse as `opaque-callback-boundary`. An object whose
  shape only the run time knows (a literal with a computed key, a spread or `__proto__`,
  `Object.fromEntries`, a plain `object[key] = value`) is checked where it is built: a callable
  `then` throws KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED (`fault: "user"`) inside the request
  instead of making a thenable, whose `then` the engine would call outside it, and a data field
  called `then` passes; a callable `catch` or `finally` refuses the same way. A refused write stores
  nothing; so that its key resolves once, a function write converts the key first, and
  `null[key] = fn` converts `key` before its TypeError. The same refusal at module load fails
  activation as KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED with `fault: "user"`; any other
  error a module throws at load, and any on Node, stays KST_SERVER_MODULE_UNAVAILABLE. A `then`
  spelled in source on a class, or on an object with a value that may be a function, a class member
  with a computed key, `Object.defineProperty` or `Reflect.set` with a run-time key, and `??=`,
  `||=`, `&&=` or a `super` write to a computed key refuse as `opaque-thenable-boundary`; a class
  that extends a package import or a scheduler refuses as `opaque-callback-boundary`. These checks
  read direct source spellings, so three gaps stay. A thenable is still built unchecked by
  reflective or indirect construction (`Object.defineProperties`, `Object.create(_, descriptors)`,
  `Object.assign`, `Object.setPrototypeOf`, a write to `__proto__`, an aliased, parenthesized or
  `call`/`apply` form of `Object.defineProperty` or `Object.fromEntries`, `new Proxy`, or
  `{ __proto__: proxy }` whose `then` answer changes between the check and the use). Its `then` runs
  with no current request, so a capability read in it refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST; a
  thenable from request A kept in module state and awaited by request B resolves B's await with A's
  result. A boundary still publishes through a computed or rest destructuring of `globalThis` or an
  indirect reference (`const get = () => createRoot`, a conditional, a destructuring default that
  calls one); a callback handed to it runs with no current request. With effects analysis off, an
  inline callback still lends its request to an authored function the checks do not see: a scheduler
  global overwritten as in `globalThis.queueMicrotask = keep`, or a `then`, `catch` or `finally`
  installed through `Object.defineProperties`. If that function keeps the callback and another
  request's job runs it later, it runs as the request that passed it (with effects analysis on, both
  refuse KST_UNSUPPORTED_SOURCE_FORM). A source pattern whose request context the rewrite cannot
  preserve refuses KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED (`rewrite-browser-context-flow`)
  before activation, naming the source module, with `reason` `unsupported-function-form` ·
  `opaque-callback-boundary` (for example a callback handed to a drizzle import) ·
  `opaque-thenable-boundary` · `unsupported-server-render`. Node admission is unchanged.

### Pi

- Opening Helm installs the `agent` group and warms the Pi Worker, spending no credentials; a Pi session starts on the first Helm command that needs it.
- The Pi Worker is a thread of the service process, so Reset and teardown end it with the service.
- Pi's credentials are only in `auth.json` under its profile directory, and the saved Karst keys in
  `karst-keys.json` beside it; an export or a backup never includes either.
- The bridge refuses an unknown route, a replay request while no replay is served or a request it cannot route without a relay (KST_MODEL_ROUTE_NOT_FOUND), a credential shape it cannot route (KST_MODEL_ROUTE_CREDENTIAL_REFUSED) or
  a provider it cannot reach (KST_MODEL_PROVIDER_UNREACHABLE) in the provider's JSON error shape and logs it to the service process's stderr under a `model-bridge:` prefix.

### Page lifecycle

- The page reads `?starter=` once, before the preview frame mounts, and removes it from the address with
  `history.replaceState`. The first opening consumes it; when that opening stops on an unfinished Reset, only the
  Reset that finishes it may use it, in place of `defaultStarter`.
- A Karst key link (`#karst-key=<key>`, a fragment so no server, log or `Referer` sees it) leaves the page's address
  as the module starts, before the phone's Continue (`takePageKarstKey`, `web/karst-key-link.js`, held equal to
  `@karst/chat/karst-provider`'s `karstKeyFromLink` and `karstKeyLink`); only the first preview frame's address
  carries it on, where the shell bootstrap takes it as on any project page ([Karst keys](helm.md#karst-keys)). A link
  opened later in the tab reaches neither the route sync's `popstate` nor its `hashchange` listener and reloads the
  page (`reloadOnPageKarstKeyLink`); a reload before the first frame's bootstrap ran loses the key.
- After the support check and the runtime lock, the page reads the project record and decides (`openingDecision`): a
  `forceStarter` other than the recorded one, a record of another starter or an unreadable one included, replaces the
  project with the forced starter and reports `reset-done` where a project existed; with a forced starter `?starter=`
  is ignored. Without a record, an offered `?starter=` opens that starter, and otherwise `defaultStarter` opens.
  A recorded offered starter starts. An offered `?starter=` naming another starter shows `switching` and starts nothing
  until answered: Switch (the only confirmation; the screen says the project is deleted) replaces the project, Keep my
  project starts it, Download full backup keeps a copy and stays. An unoffered `?starter=` or the recorded name is ignored.
- Opening a starter (`defaultStarter`, `?starter=`, `forceStarter`, Switch or the picker's Open) and the editor's
  `switch` run Reset, write the record, then start it, queued, without a reload. A switch, or a forced starter over a
  project, shows `resetting` and reports `reset-done`; a first opening shows only `starting`. A `switch` naming an
  unoffered starter, or while one is forced, changes nothing; an incomplete Reset writes no record and starts nothing.
- The `starters` and `replays` reports go with every `status` answer; while a starter is forced the first lists only
  that starter and the second none.
- The editor's `replay` names a listed replay; it is ignored while a starter is forced or when `replays` does not list
  it. Queued, it first fetches the replay's `file`; a failed fetch reports `replay-status` `failed` to the asking
  editor and changes nothing. With `backup` it stops the project, builds and offers the backup, and a failed
  backup starts the project again unchanged and reports `backup-status` `failed`, with nothing deleted. While a
  runtime runs and the record's starter is the replay's, it posts `{"load":{"file":{scenario,options},
  "confirmed"}}` (`options` is `REPLAY_OPTIONS`, `{onDivergence: "continue"}`: a karstbox replay plays on past a
  difference from its recording, Helm still marking it) to `/__karst/project/replay` over `supervisor.request`, with the asking editor's bound client id as
  `x-karst-project-client` ([Helm: Browser routes](helm.md#browser-routes)). On `loaded` (HTTP 200) it writes the record
  with the replay's starter and name, only then, so a refused load leaves no record that would write a replay file on
  a project that was not reset; a failed write is logged and takes the replace below, since a reload would replay the
  old replay on the reset project. It then sets the address to `/` and reports `replay-status` `loaded` (`replay`),
  with no stop or start. `refused` `edited` without `confirmed` reports `replay-status` `refused` (`reason` `edited`)
  and changes nothing. Any other answer, a non-JSON one, a failed request, or no runtime, client or same starter takes
  the replace: it stops the project, runs Reset, writes the record, starts once with that scenario and reports
  `reset-done` with the recorded `replay`. Every later start of a record naming a replay a load could open, of the record's starter,
  fetches its `file` and passes `{ scenario, options }` as `start`'s `replay`; any other record, or a fetch that fails,
  starts without it. Reset writes a record without `replay`.
- On a phone (`isPhone`, `support.js`: the client hints' `mobile` where sent, otherwise an iPhone or `Android …
  Mobile` User-Agent) the page first shows `phone` and loads nothing until the visitor's Continue anyway; nothing
  records the choice, so every visit asks. Tablets pass: iPadOS reports desktop Safari.
- The support check runs before any download, in KST_BROWSER_FEATURE_MISSING order. The storage check (50,000,000
  bytes free, the SQLite default's first session) applies only when no accepted-history pool exists. Outside Chrome and Firefox the page
  shows a "works best in Chrome or Firefox" note.
- A failure screen (`failed`, `stopped`, `reset-failed`) takes its plain text and actions from its diagnostic's cause
  (`launcherScreen`), the coded message (a stop's: its cause) in a closed Details, code as badge. A refusal of the
  stored project (KST_HISTORY_LOCATION_NOT_EMPTY with its found and expected format, KST_HISTORY_INTEGRITY_FAILED,
  KST_SQLITE_FILE_REFUSED, an unoffered or unreadable record, KST_STORAGE_FOLDER_UNAVAILABLE `unavailable`) offers
  Download full backup, then Start fresh, never Try again; `reset-failed` Finish reset, then Download full backup. Other causes
  offer Try again, Download full backup, Start fresh; Start fresh first once Try again ends on the code it followed since
  the last Start fresh (`repeated`); `site-updated` and a failed teardown offer Reload.
- One tab holds the runtime lock. A second tab shows `other-tab` (KST_BROWSER_RUNTIME_IN_OTHER_TAB); "Use here instead" posts `release`
  on the hand-off channel, the owner stops completely, releases the lock and shows `moved`.
- Start waits up to 10 s for the store locks and the mutation lease of a stopped or unloaded runtime, mounts the
  preview frame when the supervisor reports the preview route (`onPreviewRouted`), before the service is open, then,
  once `start` resolves, reads the service process's status every 250 ms until the first delivery is served, held or
  `none` (no accepted head). The frame's document loads while the service opens. The page shows it (`running`) when
  its editor reports `delivered` (the shell's first delivery outcome there: release installed, refusal shown, or a
  user-fault boot hold), or the status read gives one and the document loaded (its shell set the color mode). A
  `delivered` report counts only from the current start's mounted frame, before that start settles and before its
  service exits; only a restart or Reset returns a shown frame to a `starting` screen. A start that fails after the
  frame mounted removes it, whether or not it showed. A held system-fault delivery, a coded control refusal (but
  KST_AUTHORING_STOPPED `stopped` or `restarting`, below) or a failed preview mount stops the runtime and fails the
  start, also after the frame showed; a user-fault hold and `none` show the running project.
- The first unexpected exit restarts once with a notice; a second within 10 minutes stops with
  KST_BROWSER_RUNTIME_STOPPED `repeated-exit`. A failed automatic restart is `restart-failed`. There is no idle
  teardown. An exit counts as unexpected from the moment the frame shows, also before `control:`, and while a start's
  status read is in flight: a read cut short waits up to 2 s for the exit, and without one fails with
  KST_CONTROL_PROTOCOL_INVALID. An exit before `control:` with the frame still hidden fails the start.
- An authoring thread's death is not an exit: the service process holds
  delivery with KST_AUTHORING_STOPPED and restarts the service in itself ([Project](project.md#service-lifecycle)),
  and the screen stays `running`. The frame shows the hold its open feed carried until the restarted gateway refuses
  its client and the frame's document reloads. A start's status reads go on through that restart: KST_AUTHORING_STOPPED
  `stopped` or `restarting`, after it a read cut while the control channel closes, and, seen first or not, the
  supervisor's `no-channel` refusal (the process lives, its published control channel is closed) for up to 60 s, past
  which the start fails with it. A crash loop
  stays held (KST_AUTHORING_STOPPED_NOT_RESTARTED) until Helm's Restart, which is the page's restart.
- A start whose service process exits, before its frame shows, on a module it could not fetch starts again once, as
  Retry would, and logs a console warning; a second such failure shows `failed`. The browser's TypeError carries no
  code, so `failedModuleFetch` (`exit-diagnostic.js`) matches the final stderr line's message, Chrome's "Failed to
  fetch dynamically imported module" or Firefox's "error loading dynamically imported module", in the bin boundary's
  KST_PROJECT_HOST_OPERATION_FAILED or in KST_RUNTIME_OPERATION_FAILED `authoring-worker` for the authoring Worker's
  entry (its import error crosses the guest wire as EIO with the browser's text). Every other failure, those two codes
  included, fails the start at once.
- A start other than a restart after an exit that fails because a file of its image did not answer keeps the `starting`
  screen and reloads the page after 2, 5 and then 10 s, counted per tab in `sessionStorage` (`imageReloadDelay`) within
  2 minutes of the first. Such a file is `boot.json` or an eager pack with an HTTP error status or no response
  (`pack-unreadable`), the image's browser-node module that failed to import, a starter bundle file with an HTTP error
  status, or the preview Service Worker's script when its registration fails (`imageFileUnavailable`,
  `runtime-image.js`). Once the three reloads are spent, or when `sessionStorage` is refused, the start fails as before.
  A pack whose bytes differ (`pack-invalid`) or a bundle file other than its manifest states never reloads. The same
  reloads (`page-launch.js`, repeated in `launch.js`) follow a file of the page build that did not load (`page.js`, a
  module `page.js` imports at boot, or `config.json`); once they are spent the static screen shows
  KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `page-unavailable` with Reload.
- A redeploy serves only the new page build and image, so a tab running the old ones gets 404 for each of their files
  it fetches later. Requests through the image Service Worker (`/host/image-v/`: late groups, the image's host
  scripts) report it: on a file that did not load, the Service Worker asks for that version's `boot.json` without the
  cache, and when that answers 404 now and again after 20 s (`IMAGE_RETIRED_CONFIRM_MS`, past a rollout's mixed
  answers), it tells every page of the origin (`retiredImageReporter`, `image-files.js`). The Service Worker reads its header row from `/host/image.json`, which
  every deploy serves. The page stops a runtime on that image and shows `stopped` with KST_BROWSER_RUNTIME_STOPPED
  `site-updated`. A later start reads `boot.json`, packs and page build files from the page, outside the Service
  Worker: a first start reloads for an image file as above, and any start that fails then asks the site
  (`siteRetired`, `filesRetired` in `page-launch.js`): its page build's `config.json` or its image's `boot.json`
  answering 404 without the cache shows `site-updated` too. A request not answered within 5 s counts as served; a
  start failing mid-rollout can show it. Its Reload leaves the project in the origin's storage.
- Start, stop, restart, export, backup, Reset, Open and switch run on one queue. A restart, also after an
  unexpected exit, reads the record again.
- Reset takes every history, SQLite, PGlite and account lock and refuses if a folder lock is held. It saves nothing:
  only Download full backup keeps a copy. It writes the reset marker, deletes SQLite pools, PGlite stores, account pools,
  their registries and the guest cookies, history pools, in single mode the guest cache (one it cannot list or delete
  stays, and Reset goes on; in separate mode it is on the preview origin, out of Reset's reach, HRD-439), then folder
  entries except the keep list, then the project record, then removes the marker; the image script cache stays. A plain Reset and a backup use the starter of the current run (each
  opening and hand-off forgets the previous one), else the recorded offered one: Reset writes its record again and
  starts it; without either, Reset opens an offered `?starter=` held for it, else `defaultStarter`, and a backup
  names no starter. A held history lock refuses KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT and a held SQLite, PGlite or
  account lock KST_BROWSER_RUNTIME_DATABASE_LOCKED, with nothing deleted. While the marker exists the page starts no
  runtime. A folder that cannot be opened is deleted whole; losing the `pi` keep list reports `loginLost`.
- The page requests `navigator.storage.persist()` when the editor reports an accepted change and
  reports the result; Helm warns until it is granted.
- The bridge accepts a message only from the current frame window at the preview origin, after a
  `hello`/`challenge`/`ready` handshake bound to a fresh generation and the document's browser
  client id; it posts only to that window and origin. It acts without confirmation: the visitor's
  app runs in the editor's document and can send the same messages.
- Reports the page cannot deliver wait for the next editor of the same runtime; a new start drops them.

### Export

- Export (Helm's Download app) is the running service process's control request (`project-control` revision 12):
  `karst eject --native` of the history head, answered once history is recovered. The editor's `export` names the
  database mode, `sqlite` or `postgres`, or none for the default; Helm offers both, a refused mode arrives as the
  failed report. Without a running service process the page reports `failed` and boots nothing.
- The page accepts the tree only when the stream ends right after a matching `end` line whose `sha256` equals the
  archive bytes' SHA-256 (else KST_CONTROL_PROTOCOL_INVALID `incomplete-stream`), and the tree's `eject.json`
  exists, names the export result's `acceptedRevisionId` and `acceptedRecordId`, and every row it records
  (authored, assets, stylesheet, native scaffolding) matches its file by length and digest (`b3:` + 128-bit
  BLAKE3), else KST_EJECT_INTEGRITY_FAILED (`control-client.js`). It zips the tree with `fflate` and offers it.
- Download full backup (failure screens, Helm's Settings on karstbox) reads storage with no service process
  (`project-backup.js`): under every store lock, each pool file at its logical path (the pinned `opfs-sahpool`
  header), PGlite raw, the registries' records (in the manifest, each as the JSON it stores), the record, and every folder but `node-modules`, Pi's `auth.json` and `karst-keys.json` (with their `<name>.<suffix>` temporary files); files no
  reader accepts (a corrupt journal's folder, two pool files of one path) go raw under `unreadable/`; a Pi folder that
  cannot be opened is listed without bytes. A killed session's `history.sqlite-wal` lands beside `history.sqlite`; native
  `karst create --from-backup <backup.zip>` makes the backup a native project ([Project](project.md#create-upgrade-and-eject)). `karst-backup.json` names its `reason`, the image, `sourceCommit`,
  starter, history format, each file's SHA-256 and `resetPending`. A failed step is
  KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `backup-failed`. A running project shows `backing-up`, stops and starts again;
  the next editor, or else the screen, gets `backup-status`.

### Deploy

- Helm's Deploy is the service process's route `POST /__karst/project/deploy`
  ([Helm: Browser routes](helm.md#browser-routes)); the page takes no part. It exists natively and in the browser
  runtime, with an exporter, and runs one deploy or update at a time (it is recorded before anything is awaited, so a concurrent
  one joins it): the current accepted revision's SQLite export in memory (the exporter
  Export uses; its refusals pass through unchanged), with that revision's build facts (`build/facts.ts`,
  `DeployBuildFactsV1`: its `ssr` setting, its file pages from the gate's route inventory, the modules holding a
  server function, the `PUBLIC_` values the preview serves and the accepted stylesheet's assets), the tab build into a
  `CloudflareWorkerBuildV1`
  (`src/cloudflare/worker-build.ts`: the `wrangler.jsonc` fields, ES modules with a `main`, and the static assets),
  then the deploy client (`src/cloudflare/deploy.ts`). A `"use transaction"` function in the revision makes Deploy
  unavailable with KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE, naming it and its file, before any export. The `PUBLIC_`
  values are those of the release the preview serves; when it serves none, another revision's (a historical one
  included), or one whose values it does not know, Deploy is
  unavailable with KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED, and a deploy that finds that at its export stops with it.
- The client runs wrangler's REST calls one at a time over the service process's `fetch`, which in the browser runtime
  sends `api.cloudflare.com` over the page's relay (a relay inside a Cloudflare Worker may not create the account,
  Cloudflare's 1017; karstbox uses WISP): the proof-of-work challenge, the account (`/provisioning/previews` with
  Cloudflare's terms accepted), a D1 database per `d1_databases` entry, the assets upload session and each bucket
  it asks for (base64, the hash 32 hex characters of the SHA-256), the Worker (`metadata` with `main_module`, the
  `d1` and `durable_object_namespace` bindings, every migration as steps, the assets JWT; one part per module),
  the `workers.dev` route and the account's subdomain. The link is `https://<name>.<subdomain>.workers.dev`.
- Each call has a 120 s deadline, its body included; past it the call has no answer. As wrangler does, a bucket
  upload is attempted up to 5 times (waits 1, 2, 4, 8 s), and the Worker, its route and the subdomain read up to 3
  times (waits 0, 1 s), each on no answer, a 429 or a 5xx. A fresh account's token is refused at the D1 create with
  error 10000 for up to about a minute: that create, and no other D1 refusal, is sent again after 2, 4, 8, 16, 30
  and 30 s. A failure after the account exists deletes, best effort, the databases it created and, once the Worker
  upload was sent, the Worker, so no Worker outlives the token that could delete it.
- The tab build (`src/cloudflare/build/build.ts`, `buildCloudflareWorker`) builds the tree as
  `vite build --mode cloudflare` does, without Vite, on injected compilers (esbuild, which also strips TypeScript first,
  keeping JSX and directives; Babel with `@solidjs/babel-plugin`, which then sees only JavaScript; lightningcss).
  Imports resolve with `resolveImport` over a file store holding the tree and its packages, under Vite's client
  conditions (`module`, `browser`, `production`, with the `browser` field) or `@cloudflare/vite-plugin` 1.68.0's Worker
  conditions (`workerd`, `worker`, `module`, `browser`, `production`, without it), both with `solid`; a tree module's
  relative import tries Vite's extension order. A package's script file that its `package.json` `sideEffects` declares
  free of side effects is marked so for esbuild, with esbuild's pattern rules (esbuild does not read the field for a
  plugin's result); a stylesheet is never marked. The package view (`build/packages.ts`) lays the lockfile's instances
  out without an install, from the tree's `file:` archives, then each host's sources (below), and refuses a package no
  source holds (KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE). `solid-js`, `@solidjs/web` and `@solidjs/router` are the
  image's, natively the project install's, both with Karst's patches ([Decisions](#decisions)).
  Client: `@solidjs/vite-plugin` 3.0.1's generated start modules (`build/start-modules.ts`, client mode or SSR as the
  facts' `ssr` says), the tree's `karst/lucide-imports.ts` transform on project modules, each static named
  `karst/catalog` import of a client module (a project module or a package's, `karst/chat`'s among them) imported from
  the catalog chunks that define its names, so esbuild parses only those (`build/catalog-imports.ts`, mapped by the
  barrel `dist/catalog/index.js`; any other import form, or a name the barrel lacks, stays on the barrel, as the
  export's own Vite build keeps it), Solid's `"use server"` transform as a Babel pass on the facts' server modules, the
  facts' file pages with route groups and nested layouts (`build/file-routes.ts`), `import.meta.env` defined whole and
  key by key from the facts' `PUBLIC_` values with `MODE` `cloudflare` (`build/env.ts`), the server-function client
  (`clientRuntimeCode`) stamping `X-Server-Function-Build` on every non-GET call and sending a read (GET, or a read POST) that got no answer
  (a network `TypeError`, or 15 s unanswered, which aborts the try) again after 0.5 s, 1.5 s and 3 s, through an app's
  own `fetch` too, the answered try's body still aborting with the caller's signal (how Solid closes a live wire or a
  streamed result), while a write is sent once with no deadline; a read's last lost try and a write's failed request
  reject KST_SERVER_OPERATION_OUTCOME_UNKNOWN with that failure as `cause`, and `public/`, all at `publicPath` `/`. Stylesheets (`build/build.ts`): the
  export's `.karst-export/accepted.css`, the stylesheet the preview serves, is served as it is but for each
  `/__karst/style/<compile input>/<content hex>` URL, which becomes the emitted asset whose bytes the facts' asset table
  names; a project stylesheet a client module imports loads empty, since that sheet holds it. Every other imported
  stylesheet (a package's, the export's font sheet) joins in import order, its relative `url()` files emitted as hashed
  assets, and Vite's lightningcss minify runs once over them. A relative JSX asset URL (Solid's `transformAssetUrls`),
  `lazy()` under SSR and an `@import` in such a stylesheet refuse. Worker: `karst/worker.ts`, its server-function
  handler importing the tree's `karst/server-config.ts` first (with a flight-data hook, its Router and pages load at the
  first single-flight write, [eject](project.md#create-upgrade-and-eject)), the tree's `karst/commit-modes.ts`
  transform (refusing `"use transaction"` with KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE), its `karst/read-grants.ts`
  transform, then its `karst/authored-throws.ts` transform, so a server function's own thrown answer reaches the page as
  in Karst ([Project](project.md#create-upgrade-and-eject)), one minified `server.js`, and `wrangler.jsonc` read as
  `CloudflareWorkerConfigV1`,
  any migration step but `new_sqlite_classes` refused. A form it cannot build refuses KST_CLOUDFLARE_BUILD_UNSUPPORTED
  naming the file and the
  form; a failure of its own compiler passes or bundler, and a Karst-generated input that is missing or fails
  (`wrangler.jsonc` and its Worker configuration, `karst/app.tsx`, `karst/worker.ts`, `karst/db.cloudflare.ts`, the
  lockfile when missing, a generated Vite plugin module, `server.js`, or `.karst-export/accepted.css` when a project stylesheet
  loaded empty), is KST_INTERNAL_FAULT (`cloudflare-build`). A lockfile the reader refuses keeps its own code
  (KST_DEPENDENCY_FILE_MALFORMED, KST_DEPENDENCY_SOURCE_UNSUPPORTED), and natively a missing compiler package KST_INSTALLED_PACKAGE_MISSING. Not built: per-chunk CSS, pick-exports, source maps, the
  client-mode `index.html` prerender (the Worker renders the same shell). The deploy route runs it in a Worker thread of
  its own (`cloudflare-build-worker.js` in the release, `build/launch.ts`). Natively (`build/native.ts`) it runs on
  Karst's esbuild and the project install's Babel, Solid JSX plugin and Vite's lightningcss; a package comes from the
  tree's `file:` archives, the project's `node_modules` at the locked version, or the registry, each archive checked
  against the export lockfile's integrity and held only for that build. In the browser runtime (`build/guest.ts`) the
  Worker selects the image from the environment it inherits and runs on the image's compilers: esbuild-wasm and lightningcss-wasm (for Vite's) through
  `@karst/browser-runtime/providers`, and the image starter's `@babel/core` and `@solidjs/babel-plugin`; the package
  view reads the `export` group's late-pack files over the image's files. A lockfile that pins `@babel/core`,
  `@solidjs/babel-plugin` or `lightningcss` (any instance) at another version than the image runs refuses
  KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE. A build without an answer in 300 s ends its Worker and fails
  KST_INTERNAL_FAULT (`cloudflare-build-deadline`), as does a Worker that fails (`cloudflare-build-worker`); the guest's
  `worker_threads` takes no `resourceLimits`. The Worker closes the image's WASM providers before it answers.
- The proof-of-work solver is wrangler's, on `@noble/hashes`' synchronous SHA-256, in a Worker thread of its own
  (`cloudflare-pow-worker.js` in the release).
- Each finished deploy joins the list, newest first (`src/cloudflare/deploy-records.ts`): one JSON file, `deploys.json`,
  in `.karst/state/secrets` (in the browser runtime the storage-backed Secrets folder), so it survives a reload and a
  restart, and Reset deletes it. Past 20 rows a new deploy evicts the oldest ended rows; a live (`available`) row is never evicted. A
  row holds the deploy's id, finish time, latest update's time, the running version's accepted revision id, app link,
  `expiresAt` and standing (`available`, `expired`, `token-refused`); while `available` it also holds the Worker's last
  Durable Object migration tag, the claim link and the account's token
  (`CloudflareRemovalV1`: account, token, Worker, databases), which no reply, diagnostic, URL, log line or export
  carries. Exports, accepted history and the product agent's tools never read it; authored server code, with Node
  authority over the same filesystem, can, as it can `.env` (HRD-418). The route reads the file once. One service process runs per project
  (in the browser runtime one tab holds the runtime lock), so that process is the only writer; each change replaces the
  file (a temporary file and a rename) with the list in memory, saves queued in order. A failed save keeps the change in
  memory and the deploy `deployed`: each status then carries `unsaved`, the storage error as
  KST_PROJECT_HOST_OPERATION_FAILED, and a status read with no save under way saves again until one lands; a reload
  before that shows the list as it was. Loading the list, and any read past a row's `expiresAt`, erases its token and
  claim link (`expired`). Delete removes the Worker and its D1 database by the stored token and drops the row;
  Cloudflare refusing the token (401 or 403: claimed, or gone) erases it (`token-refused`), and a missing resource
  counts as removed. `forget` drops an ended row without calling Cloudflare; a live one refuses 409
  KST_HISTORY_REQUEST_INVALID (`unsupported-operation`). A list the route cannot read refuses status and Deploy with
  KST_PROJECT_HOST_OPERATION_FAILED, naming the repair: in the browser runtime Reset and what else it clears,
  natively deleting the file.
- Update replaces an `available` row's app in place (`updateDeployment`): the link, the claim link and the expiry stay. It
  exports and builds as Deploy does, under an id of its own, and uploads under the row's Worker name with the row's
  database bound and no Durable Object migration, which Cloudflare refuses a second time (10079). Another last migration
  tag, or a build without exactly one D1 database, fails KST_CLOUDFLARE_UPDATE_UNAVAILABLE before any call.
  - The database's own migration record decides whether its data stays (`deploy-schema.ts`): an export holds one migration
    whose folder name never changes, and the Worker skips a name already recorded, so a changed schema over the old
    database would never be applied. Every recorded name and SHA-256 in the exported tree, or a tree without migrations,
    keeps the data. The SQL starts with a comment naming each column's storage ([Data](data.md)), so a change that keeps
    the SQL types (text to JSON, boolean to date) is a changed schema too; an enum's values are not. Otherwise, without `resetData`, the update fails KST_CLOUDFLARE_UPDATE_RESETS_DATA with nothing
    changed. `resetData` permits a reset and does not force one.
  - After the upload the record is read again. A changed schema is reset in one D1 query call, which keeps nothing of a
    failing statement: it drops every table and view but `_cf_*` and builds and records the exported migrations. An unused
    database is set up the same way without drops, so an old Worker still answering for some seconds cannot apply its
    schema. If it did so before that, the update fails KST_CLOUDFLARE_UPDATE_RESETS_DATA with `uploaded: true` unless
    `resetData` is set. A call without an answer is settled by the record; otherwise the update fails
    KST_CLOUDFLARE_UPDATE_RESET_FAILED, and the next Update settles it.
  - A failed update removes nothing. Once the upload is accepted the row names the new revision and its time, whatever the
    database then does; an upload without an answer fails saying the new version may be up. At the first read a token
    refused with 10000 is retried for 90 s, as at a first deploy; Cloudflare's own 401 or 403 error answer then ends the row
    (`token-refused`), and a 401 or 403 without Cloudflare's errors only fails the update. The last run's outcome stays
    readable by its id after another row's Delete. The
    row's Delete refuses 409 while its update runs, and its Update while its Delete runs.
- Deploy is unavailable in the browser runtime without a relay (`HostNetworkFacts.nodeEgress`;
  KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE), with the SQLite export's refusal, and with KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE or
  KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED (above). A deploy fails with KST_CLOUDFLARE_API_REFUSED (an error answer, a malformed
  answer, a challenge outside the solver's bound, or no answer), KST_CLOUDFLARE_RELAY_LIMITED (the HTTP relay
  answered 429, coded `relay-rate-limited`), KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE (browser runtime only: the guest refused
  `ENETUNREACH`, or Cloudflare answered 1017 to a relay inside a Worker: `reason: "worker-relay"`), the build's KST_CLOUDFLARE_BUILD_UNSUPPORTED, KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE,
  KST_DEPENDENCY_FILE_MALFORMED, KST_DEPENDENCY_SOURCE_UNSUPPORTED, KST_INSTALLED_PACKAGE_MISSING or KST_INTERNAL_FAULT, or an uncoded throw's KST_PROJECT_HOST_OPERATION_FAILED. A status read while a deploy runs skips the export probe and reports Deploy
  available; an idle read whose probe throws reports Deploy unavailable with the fault.
- Helm's Deploy row, after Download app in Settings → Project (`deploy-channel.ts`, `deploy-panel.tsx`), shows once
  the route answers, disabled with the status's reason or without project actions; without an exporter (404) there
  is none. Deploy's dialog gives wrangler's terms notice,
  linking the Terms of Service and Privacy Policy, and "The app is public, starts with an empty database, and is
  deleted after 60 minutes unless claimed"; Accept and deploy sends `deploy`. While a deploy runs, the one Helm started or one it finds
  running, also after a reload, Helm reads its status every second and shows its stage; after 60 unanswered or
  refused reads it says the outcome is unknown. A deploy it followed toasts Deployed, saying the link may answer 404
  for a minute (`workers.dev` lags the deploy), or Deploy failed with its diagnostics; an update toasts Updated or Update
  failed, and one this Helm page sent that failed KST_CLOUDFLARE_UPDATE_RESETS_DATA opens a dialog naming the app, which sends
  it again with `resetData`. An Update that joined another run says it did not start. Below it, the list: each row
  shows the app link, for about a live deploy's first minute by Helm's clock "The link can take a minute to work.",
  "Deployed" or "Updated" with its local date and time, "Revision" with the short accepted revision id and,
  while the row is `available` and Helm's clock is before `expiresAt`, a claim link "Claim by HH:MM" (each link in a
  new tab), Update and Delete, which asks first; otherwise "Expired or claimed" (Karst cannot tell which) and Remove from
  list. Each button's label names the app's host. A refused Deploy, Update or Delete shows under the row; `unsaved` warns.
- Helm's chat and dock offer Deploy on the card of a finished turn whose last saved project write made the latest
  accepted revision (`turn-deploy.tsx`, `turnDeployChoice`), over the Deploy row's controller: a live app built from
  that revision leads as Open app; else the newest live app leads as Update app, or Deploy once that app expires within
  5 minutes by Helm's clock (Update keeps the expiry); with none live, Deploy alone. A split button's menu holds the rest:
  New deploy, the other live apps' Updates and the leading Update's expiry. While Deploy is unavailable only Open shows.
  Using a card moves the confirmations to the chat; a running stage shows under the footer, and, while the chat holds
  the confirmations, a refused command's notice. While such a card shows, each change of the latest or served revision
  reads the status again; a read's answer lands only when no later read or command was sent.

## Limits

- Chrome, Chromium and Firefox are the supported browsers. The runtime needs cross-origin isolation,
  `SharedArrayBuffer`, Service Workers and OPFS synchronous access handles. Helm's Resources figures need
  Chromium.
- `/m/r/` and `/__karst/project/shell/` name only the running image's release files, as `/host/image/<version>/` names
  only its image: a tab still running a replaced image gets 404 for files the new one lacks. No served revision names
  another release's files ([release upgrade](preparation-and-admission.md), [historical
  serving](client-delivery.md#historical-mode-serving) and [program
  relinking](client-delivery.md#installed-packages-in-the-browser) see to it), and shell asset URLs come from the
  service's own frozen manifest.
- The browser origin is the boundary; guest JavaScript is not confined from it. In single mode
  open-client project code can read, change and delete provider credentials, Pi folders, PGlite and SQLite
  databases and accepted history, and drive the launcher. It can also write the script cache, whose
  entries the service process runs and Reset keeps, and the guest cache, whose entries the editor loads; neither
  checks a hit's bytes. In separate mode the preview origin
  cannot read the runtime's stores, but guest code there can write that origin's guest cache, and Reset, which runs on
  the sandbox origin, leaves it, so planted entries outlive Reset (HRD-439). The editor bridge accepts the visitor's app's messages as the editor's.
- The sandbox origin admits `'unsafe-eval'`: browser-node evaluates CommonJS by indirect `eval`.
  Authored client ES modules still never require it.
- The page's `fetch` is a wider network authority than loopback: any CORS-admitting origin the CSP
  allows.
- A browser storage eviction removes every store and the reset marker together; the next visit
  opens a fresh starter, and nothing detects the loss. A new image that cannot read old history
  loses the project.
- A process that exits or is killed without `close` or `fsync` loses its unflushed descriptor
  writes.
- For a project that selects PGlite, 0.5.13's `opfs-ahp` VFS never flushes data files (the Worker only calls `syncToFs`), so
  a PGlite commit is durable against process, Worker and tab termination only; an OS crash or
  power loss can lose an acknowledged commit. A SQLite commit makes no flush, so those lose the commits since the last
  checkpoint; whether a checkpoint's sync reaches the disk is the browser's `flush()`, established on Linux Chrome only.
- The first-visit check's `FIRST_SESSION_BYTES` (`web/support.js`) covers the SQLite default's first session. A project
  that selects PGlite peaks far higher (near 1 GB of origin usage while a new store's files are open), and the check
  does not cover it. A new store opens at the first edit that declares a collection, and with too little quota it is
  refused as Durability says, with the previous revision still served. A retained store needs some quota above its
  closed size to reopen. Once the quota allows, the next boot opens either store, finishing an interrupted
  initialization.
- Each synchronous filesystem call is a round trip through the page's main thread; a busy page
  slows every Worker.
- The authoring thread and the Pi Worker have no heap limit (no guest thread takes `resourceLimits`); Helm's
  Resources tab shows measured memory, amber past 75 % of `jsHeapSizeLimit`. A Worker heap reaching that limit ends
  the tab (Chrome); measured bytes include ArrayBuffers, so amber can show without heap pressure.
- The load set grows with every module any process loaded under one install and each process
  reads it whole. The first load after an install pays the full resolution cost.
- One project per browser profile and origin; one tab runs it.
- Telemetry has no backend: the page keeps the opt-out preference and sends nothing.
- Not in the runtime: shells, native addons, `child_process` beyond `spawn` of `node`, Brotli, HTTP/1
  parsing, HTTP/2 sessions, file watching (`fs.watch`, `fs.watchFile`, `fs.unwatchFile` and
  `fs.promises.watch` refuse with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE), `node:crypto` beyond digests, HMAC, randomness,
  secret keys and asynchronous `argon2`, managed Postgres.

## Decisions

- Every subscription sign-in karstbox admits, xAI's included, takes the relay, since a subscription credential never
  goes through the page's `fetch`. Rejected: leaving out xAI's sign-in while its model route was the page's alone.
- A phone gets a warning with Continue anyway, not a refusal, because the detection reads the
  User-Agent and a wrong guess must not lock a visitor out; no session's peak memory is measured, so
  tablets are not gated. Rejected: a hard block, and gating small viewports or coarse pointers, which
  catch narrow desktop windows and touch laptops.
- An origin holds one project, and the record names only the starter it was opened from: a switch is
  a Reset followed by the new starter's opening, and a first opening resets whatever stores an
  unrecorded origin holds. Rejected: per-project storage slots, and a fallback to another starter
  when the recorded one is not offered.
- A `?starter=` link naming another starter is asked about on the page before anything boots, so Switch boots once.
  Rejected: booting the stored project and asking in Helm's Settings, which boots twice on Switch.
- `karst/dist`'s ES modules are lowered in place, because twins put a second copy of each module in the boot download
  and page memory; plain file reads therefore see lowered text, and from-bytes loads are refused, since that text loaded
  again is a second instance whose relative imports no hook can redirect. Rejected: keeping both forms; a `/workspace`
  link to `/runtime/karst`, which resolves the release's own dependencies; lowering hook-reachable packages
  (`karst/node_modules`, sqlite-wasm) in place; a build-time module-graph proof, which cannot follow computed imports.
- A storage folder's `stat` and `readdir` are answered from a page copy of the folder's index that changes only by the
  entries the folder Worker reports a change committed, because the page is the folder's one writer. Rejected: a
  read-through metadata cache with its own invalidation (browser-node's caching provider).
- The browser image rebuilds Pi's bundle without highlight.js (TUI only), undici (whose global `fetch` would replace the
  runtime `fetch` in the Pi Worker), code no browser runtime login, model or mode reaches, and Pi's executables, about a
  third of its bytes. Rejected: ship Pi's bundle unchanged.
- No process pins `fetch` and its classes: the rebuilt Pi installs no undici `fetch`, and a Pi
  extension that replaces `fetch` loses the runtime's network, an accepted loss. Rejected: Pi's
  launch option `fixedFetch`, which made assignments to them no-ops.
- A SQLite store's stop leaves a Worker that closed to end with the process, because terminating it just before exit can leave
  the service process's Worker a target that never answers. Rejected: a wait or a fresh-Worker probe after the terminate, which only shrinks the race, since Chrome
  offers no signal of a Worker's real end.
- Runtime strings that share a namespace with project code (window events, DOM ids, meta names, cookies, browser
  storage, CSS custom properties, import specifiers and virtual URLs) use the prefix `host`, because a product rename
  should not move them and an unprefixed `root` or `navigate` would collide with authored code. Product surface and Pi
  names keep `karst-`. Rejected: the product name as the prefix.
- Browser server modules carry their request in a frame per call that enters it at entry and at each resumption and
  leaves before each suspension point ([Admission](#admission-under-the-profile)), because browser-node's
  `AsyncLocalStorage` does not cross `await`. Rejected: running every synchronous expression in a request wrapper, which
  had to lower or refuse every statement form; a fallback to the enclosing call for every function, which ran a method a
  job called as the request that created it; and fixing stream callbacks to their creator, which pulled for request B as
  request A.
- A browser server module imports any package, as on Node, because package code reads no capability and so never needs
  the request; only a callback a package defers loses it, and refuses on its capability read (Pondr's js-chess-engine was
  refused). Rejected: an allowlist of packages without callbacks, and admitting only data-only calls.
- Under `denyPrivateRanges` the agent fetch refuses every redirect, because a page `fetch` follows
  one without showing the target first, and sends a public name unchecked, because nothing here can
  resolve it. Rejected: following and checking `response.url` afterwards (the hop was already sent),
  and refusing every name (no request would pass).
- The service process gives just-bash its own enforcing `fetch` instead of just-bash's network layer, because that
  layer requests `redirect: "manual"`, which the service process's guest fetch refuses (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE). Under
  `"allowlist"` it refuses redirects, since a followed redirect's target cannot be checked before
  it is sent. Rejected: just-bash's network layer over the service process's fetch.
- A WISP hop that epoxy refuses with `Hyper: channel closed` is sent again, and the page, not
  epoxy, follows redirects, so a resend repeats only a hop that never left. Rejected: resending the
  whole fetch, which sends a POST answered 303 twice when the next hop meets the closed connection;
  and a new epoxy client when the WISP WebSocket closes, which misses an origin's own idle close.
- The SQLite store lives in a dedicated Worker owned by the service process, with one connection that every host child and
  parent read uses, because `opfs-sahpool` lets one context hold the files and a parent could not read beside a live host.
  Rejected: the host child holding the connection, which needs three ownership states that cluster on shape work, where
  the parent reads most; and the service process's own thread, as accepted history does, where a slow statement stalls
  the gateway and Helm and a wasm trap takes the service down.
- The SQLite store uses `opfs-sahpool`, as the browser accepted-history store does, so it needs no second VFS, under
  `locking_mode=EXCLUSIVE`, `journal_mode=WAL` and `synchronous=NORMAL` (as for the server's WAL databases): a commit
  makes no flush, and the store already has one connection, which is all exclusive locking allows. It accepts that an OS
  crash or power loss drops the commits since the last checkpoint; a tab close or a Worker death drops none. Rejected:
  `journal_mode=PERSIST` with `synchronous=FULL`, which survived those crashes too, at 4 flushes per commit.
- sqlite-wasm is pinned to a release that reports a held reserved lock correctly and can keep a pool's files when its
  install fails (`preserveOnInitFailure`), for the project's store and for accepted history's alike. Rejected: a release
  whose failed install deletes the pool, and a new pin for the data store alone, since one image pins one version.
- A folder-sourced configuration refuses under the profile (`folder-sourced`), because no browser writer needs a folder
  observed: agent edits go through accepted history, and a history-sourced project never reads what authored server code
  writes to `/workspace`, which the next start rebuilds. Rejected: a one-second capture timer, and letting the guest's
  `fs.watch` refusal degrade the binding to permanent observation gaps.
- A browser runtime configuration edit refuses, by a code and by EROFS, since `/workspace` is memory and the next start writes the
  file again. Rejected: a durable override, which adds a store and a merge with the image's template; and a silent discard, which
  reports a change and then opens the project without it.
- PGlite stays selectable on a browser host, through the image's template or the `workspaceFiles` override, while new
  browser projects default to SQLite, and no memory or latency threshold stops the switch. Rejected: a stop condition
  like the native default's, since PGlite's missing flush makes write latency not like for like.
- A script cache hit is the `match()` response, and a start whose service process fails on a module fetch starts again
  once, in new Workers. Chrome gives a `new Response` no code cache (`CachedMetadataSender::Create`), and the code cache
  is most of the saving; but under load Chrome cancels some Worker module loads answered straight from Cache Storage
  (net::ERR_ABORTED), only for modules large enough to get a code cache, and the start fails with
  KST_PROJECT_HOST_OPERATION_FAILED, or KST_RUNTIME_OPERATION_FAILED for the authoring Worker's entry. Only new Workers help, since a realm keeps a failed module and the failing chunks
  are imported by relative URLs inside the graph. Rejected: answering a hit in a `new Response`, which never failed but
  gives up the code cache and slows warm starts by about half a second; and waiting for the old runtime's Workers to
  end, which did not stop it.
- A start that fails on an image file that did not answer reloads the page: for a few seconds after a redeploy,
  Cloudflare answers one tab's requests from both Worker versions, so the page config can name an image whose files
  reach the other version (404), in either direction, and only a reload reads the config and every file again. Rejected:
  a restart in the document or a retried request, which keep a config naming a removed image and any failed module
  import; and keeping the previous image's files in a two-stage deploy, which needs the previous build at deploy time.
- The page's modules and configuration are served under a path naming their build (`/host/b/<build>/`), named by the
  launcher document, so one page load cannot import modules of two Worker versions during a rollout; the loader outside
  every build (`launch.js`) imports nothing, and the preview Service Worker sits under its image's version. Rejected:
  fixed `/host/` paths, where a load mixed both versions' modules and a tab could get another image's preview worker.
- A tab running an image the site no longer serves stops with KST_BROWSER_RUNTIME_STOPPED `site-updated` instead of the
  site keeping previous images: keeping one needs its bytes at deploy time and covers only the deploys it keeps, so a
  tab older than those still needs the refusal.
- The Cloudflare tab build bundles the image's Karst-patched `solid-js`, `@solidjs/web` and `@solidjs/router`, though
  an export installs them stock, because the patches only add exports and a guarded hook the app never calls (a
  human ruling). Rejected: stock copies in the `export` late group, which cost image bytes for no behavior difference.
- Deploy's stylesheet is the preview's: the tab build serves the accepted stylesheet the export carries, so a deployed
  app looks as the preview did and the build runs no second Tailwind pipeline that could drift (a human ruling). Its
  rule sets can differ from the downloaded export's `vite build`, which scans files rather than the gate's normal forms.
  Rejected: Tailwind over the tree as `@tailwindcss/vite` runs it.
- Natively Deploy runs the same build function as the browser runtime, so both hosts build the same way and a deploy
  installs nothing (a human ruling). Rejected: the export's own Vite build, which needs its install and about 180 MB
  for the Cloudflare plugin. Limit: the build asks `registry.npmjs.org`, or the URL the lockfile records, for a package
  the project lacks, without the project's `.npmrc` registry or credentials.
- Update keeps a live deploy's account and link, and empties the database in place when the schema changed, after asking (a
  human ruling). Rejected: a fresh account for every change, which loses the link and the data; and a new database
  beside the old one, since a temporary account holds one.
- Deploy keeps the `workers.dev` subdomain Cloudflare assigns the temporary account. A token may replace it (delete, then
  set an unused name), but that adds two calls, a taken-name failure and an unmeasured serving delay for a link that
  expires in hours.
- Deploy builds with the tab build, not real Vite 8 in the tab, because Vite there adds megabytes of download and
  hundreds of megabytes of peak memory, and needs a fresh Worker per build and a layer of shims (a human ruling).
  Rejected: Vite in the tab, whose output equals the native build's, kept as the option if the tab build's drift from
  Vite becomes costly.
- Reset saves no copy of the project: Download full backup, offered beside Start fresh and named in its confirmation, is the
  only one (a human ruling). Rejected: an automatic backup in OPFS before each Reset, which duplicated Download full backup
  and added a store, a list with Delete, and a refusal screen when the backup did not fit.
