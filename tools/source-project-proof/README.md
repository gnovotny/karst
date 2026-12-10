# Source-tree project runner

Run the current checkout's Karst CLI against any project without assembling, packing, publishing,
or installing a Karst release:

```sh
cd /path/to/project
/path/to/karst/tools/karst-source.mjs start
/path/to/karst/tools/karst-source.mjs inspect
```

`dev` and `agent` prepare a runtime under `.karst/source-runtimes` in the checkout. A runtime
contains the few generated child/browser artifacts that Node and the browser cannot execute from
TypeScript source, plus a dependency authority derived from the checkout's current lockfile and
installed packages. Other CLI commands execute directly from source and do not prepare a runtime.

There is one runtime directory per exact source state: its name is derived from the current tracked
and untracked package-source bytes, the commit and the npm version. A `dev` started after a source
change builds a new directory and leaves the one a running `dev` uses in place. Each process
records the runtime it uses under `.karst/source-runtimes/.users`; a runtime is deleted at the
next start once no live process uses it. A second runtime adds about 70 MB, because unchanged
installed packages are hard links to the first.

`agent` uses the runtime of the `dev` that hosts the project's service, whatever the checkout holds
by then, and builds nothing.

This is developer evidence, identified by checkout path and source digest. It is not standalone or
installed-release evidence.

`pnpm spawn --source` sets up a whole session this way: it writes a starter's files without a
manifest or an install, runs `dev` and `agent` from this checkout in two Herdr panes, and opens
Chrome. Outside a Herdr pane it runs `dev` in the current terminal and prints the `agent` command.
`--example ui-demo` selects that starter in either variant:

```sh
pnpm spawn --source --example ui-demo
```

A change under `packages/` reaches the running project after `dev` is restarted: the restart
rebuilds the runtime before the project opens. There is no hot reload.

The rebuild reuses what the change did not touch. Bundles, child executables, declarations and
dependency reference facts are kept in `.karst/source-build-cache`, keyed on the files each one
read as they are on disk, committed or not. The declaration type check reuses its results for
unchanged files from `.karst/source-declaration-check`. Installed packages are linked from the
newest other runtime when their store directory, size and modification time are unchanged. The
Solid kernel and the browser shell are rebuilt every time. The library partition is compiled once
per runtime into `library-partition.bin` beside `package/`, so a service started on it decodes
the partition instead of compiling it. A rebuild after a change in the
Helm takes about 15 seconds, including the partition compile; the first build takes half a minute or more.

Other sessions edit the checkout while a build reads it. A build unit is stored only when its
inputs are still the bytes the build started from. When any source byte changed during the build,
`dev` says so and the runtime is used for that start only.

Run the repeatable no-database lifecycle proof with:

```sh
node tools/source-project-proof/run.mjs
```

The proof starts a disposable project through the release gate's service harness with this
checkout's `karst-source` as the project's `karst`, publishes a `.ts` server function, and applies
and serves a source successor. Each revision counts as served when the browser serves its version
and its `src/app.tsx` interpreted unit holds that revision's text.

For the same opening/successor reproduction with a schema and one project-owned PGlite worker:

```sh
node tools/source-project-proof/run.mjs --installed-project-proof database
```

Both modes report opening and successor durations. Database mode also verifies that the worker
and data-directory identities stay unchanged. The harness bounds the opening and the successor
waits at 180 seconds each. This is a small developer reproduction, not the complete installed
database/cleanup journey.

To resume an existing installed-project state with current checkout control-plane code while
retaining that project's exact installed executors, frozen runtime, and dependency authority, run:

```sh
/path/to/karst/tools/karst-source.mjs --project-runtime start
```

This mode picks up control-plane fixes directly. Fixes inside a packaged child executable still need
a rebuilt installed archive. The accepted project's identity-bound executors and compiler inputs remain
those from its installed package. This mode is for failure-fix iteration. It does not replace final
installed-release evidence.
