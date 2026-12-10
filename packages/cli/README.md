# @karst/cli

Private source package for the command bundled into the standalone `karst` release.

## Standalone project use

Install an exact standalone release, then create and run a project:

```sh
karst create my-project
cd my-project
npm start
```

`start` requires root `karst.config.json` directly under the current directory. It does not search
parents. It validates that file before creating `.karst/` or runtime children. It owns the project
mutation lease, Session, source synchronization, local application and browser service in the
foreground. It prints the browser URL and does not open it. Stop it with `SIGINT` or `SIGTERM`.

From a second terminal at the same project root:

```sh
pnpm karst:inspect
pnpm agent
```

`inspect` is read-only and reports the saved, accepted, source-synchronized, active and served
state. A live inspect locates the existing control socket without first accepting the saved
configuration; a stopped inspect validates locally and reports stopped only for a valid file.
`agent` locates that same socket without creating `.karst/` and attaches one provider client to
the existing `start` service; it does not start a second service. Only one mutable agent attachment
is allowed. Use `--harness pi` (the default) or `--harness claude`, with optional `--model` and
`--thinking` values supported by that provider. The first Pi launch uses
`openai-codex/gpt-6-luna` with `low` thinking. Later launches remember the last selected harness,
model, and thinking level for this project. Use `pnpm agent -- --continue` to reopen the latest
session or `pnpm agent -- --resume` to choose an earlier session. `--reasoning` remains an alias for
`--thinking`.

Generated projects depend on the exact immutable `karst` release that created them; no workspace
package spelling or checkout path is emitted. Provider credentials remain in the provider
environment and are not stored in the generated project. Existing `karst eject` and `karst
replay` commands remain available through lazy command loading.

## Project configuration

`karst.config.json`'s optional `delivery` object controls server-owned UI delivery. Every field
below is startup-bound: an edit while `start` is running reports `restart-required` at the next
`inspect` rather than taking effect live.

- `delivery.ssr` — `boolean`, default `false`. `true` prepares and binds the admitted UI plan and
  serves native server-rendered HTML for the initial document instead of the browser-rendered
  shell; the browser then hydrates the whole root. Right after enabling it, after a restart
  with no UI-bearing revision accepted yet, or for a project with no UI placement declarations, the
  active image may have no bound UI plan; the document route serves CSR in the meantime and reports
  `KST_SSR_ACTIVATION_PENDING` (activity bus, terminal and `.karst/logs/activity.log`) until the next accepted
  revision binds one.
  SSR outcomes appear on the same terminal and log lines: `ssr failed; served the failure document`
  or `... the client render` with the code, `ssr fragment <slot>@<site> failed on the server` for
  each failed async section, `ssr error handled by ...` for an authored error owner, and one
  outcome per failed section: `ssr fragment ... recovered in the browser` after the browser
  confirmed its fresh render, `recovery failed in the browser` after the browser reported a
  failure, or `recovery unconfirmed by the browser` when 60 s passed without a report. The server
  failure line stays after a recovery. The document streams: the shell and each ready section are
  sent as soon as they render. A managed action or write refused in a section that renders after
  the shell ends the document with `ssr bootstrap refused after the shell` and `KST_SSR_REFUSED_AFTER_SHELL` (its
  `cause` names the refusing code); the page never renders that section and reloads on the next
  promotion. A section still pending at the 30 s render deadline fails at its boundary and is
  reported like a failed section (`KST_SSR_RENDER_TIMEOUT`). `ssr document ended before its terminal record`
  reports a streamed document that broke off. Diagnostics the browser reports appear as
  `browser diagnostic: <code> ...` lines.

Scaffolded projects omit `delivery` entirely, which resolves identically to `{}`.
