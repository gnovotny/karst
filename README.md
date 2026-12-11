<h1 align="center">
  <img src="docs/assets/karst-logo.svg" height="88" alt="" /><br />
  Karst
</h1>

<p align="center">
  <strong>An experimental AI builder and platform for full-stack web apps and websites.</strong>
</p>

<p align="center">
  <a href="https://karstbox.port80.ch/">Sandbox</a> ·
  <a href="docs/specs/README.md">Docs</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue" alt="License: AGPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/status-pre--release-orange" alt="Status: pre-release" />
  <img src="https://img.shields.io/badge/node-24.15%2B%20%7C%2026.x-339933?logo=node.js&logoColor=white" alt="Node: 24.15+ or 26.x" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <a href="https://github.com/solidjs/solid"><img src="https://img.shields.io/badge/Solid-2.0-2C4F7C?logo=solid&logoColor=white" alt="Solid 2.0" /></a>
</p>

> [!IMPORTANT]
> Karst is pre-release software and is not production-ready. Expect breaking changes, and do not rely on it for
> production apps or data.

## Reshape a running app

With Karst, you continuously reshape the application while it runs. Agents author TypeScript and [Solid 2.0](https://github.com/solidjs/solid) through source edits,
higher-level structural operations and template fills. Structural operations act directly on the app’s intermediate
representation (IR), without requiring the agent to write source code. The interpreter executes this IR and applies
incremental changes to the running app, letting preview deltas stream into your browser as the agent works.

**As a platform**, Karst turns accepted revisions into live updates, without a separate manual build, deploy or
external version-control workflow. Updates reach connected browsers while preserving UI state where possible.
**As a builder**, Karst offers one-click deployment to publish a revision to the web.

One continuous loop, **edit → gate → deliver**, replaces the separate tools and manual handoffs of a traditional
development pipeline:

1. **Edit:** the agent edits source, applies a structural operation or fills a template.
2. **Preview:** eligible changes appear in the running app as the edit streams.
3. **Prepare:** the gate resolves the candidate's dependencies, checks its types and assesses its impact.
4. **Admit:** the candidate is accepted and recorded, held for confirmation, or refused with diagnostics for repair.
   Refused changes leave the last accepted revision running.
5. **Deliver:** accepted revisions update the server and connected browsers, keeping UI state where possible.

[![Karst demo showing an app changing during an agent turn](https://github.com/user-attachments/assets/837fc71f-76a8-4464-b982-bef7cc4c4edb)](https://karstbox.port80.ch/)

## Key features

- **[Browser sandbox](https://karstbox.port80.ch/):** the entire builder runs in your browser, with no installation or
  server setup. Connect a model provider to build full-stack apps, or watch a replay to see it in action.
- **Live updates:** watch edits stream into the running app. Accepted revisions update the server and connected
  browsers, preserving UI state where possible.
- **Full-stack foundations:** server functions, a data layer, auth, storage, theming and a component library built on
  [Solid 2.0](https://github.com/solidjs/solid).
- **Structured agent authoring:** source edits, IR operations and template fills give agents multiple ways to build
  and change an app. Built-in guidance and repair diagnostics support efficient authoring, including with smaller models.
- **Programs:** child applications mounted or attached to the main app. Build disposable prototypes, embed generated
  interfaces, or let users customize the app and add their own features.
- **Revision history:** accepted source changes are recorded automatically. Inspect earlier revisions and restore
  the app's source to a previous revision.
- **Deployment:** publish a revision to the web with one-click deployment, then update it as the app evolves.
- **Source ownership:** export your TypeScript, Solid 2.0 and Tailwind app as a Vite project to develop and run outside
  the builder.

## Quickstart

**In your browser:** open the [sandbox](https://karstbox.port80.ch/), connect a model provider and build an app, or
watch a recorded replay. No installation needed.

**Locally** (Linux, Node 24.15+ or 26.x, pnpm 11 or 12):

```sh
git clone https://github.com/gnovotny/karst && cd karst
pnpm install && pnpm spawn
```

Open the printed URL. See [model setup](docs/guides/model-setup.md) and [spawn options](docs/guides/spawn.md).

## How it works

![The loop: the agent's change passes the gate, is recorded and delivered, or returns diagnostics](docs/assets/readme-loop.svg)

### Authoring

The agent in the assistant panel works through the Model Context Protocol (MCP). It inspects the project, edits
source, applies structural operations and fills templates; all three paths pass the same gate. For supported
requests, a classifier picks a built-in operation instead, such as changing an element's text or adding a collection
field. See [authoring surface](docs/specs/authoring-surface.md) and [classifier](docs/specs/classifier.md).

### Source, IR and the application graph

TypeScript and Solid source is normalized into an IR called Normal Form (NF), which supports analysis, structural
edits and interpreted execution. Above it, the application projection graphs routes, components, collections and
server operations and how they relate. Agents navigate with it; the Structure tab draws it. See
[NF/IR](docs/specs/nf-ir.md) and [projection](docs/specs/projection.md).

![A component as source, as an NF tree and as projection nodes](docs/assets/readme-source-graph.svg)

![The Structure tab's projection graph of a stock-trading app](docs/assets/projection-graph.jpg)

### The gate and revision history

The gate resolves each candidate's dependencies, checks its types and execution requirements, and assesses its impact
under the project's admission policy. A type error comes back as a diagnostic; the agent repairs and resubmits while
the last accepted revision keeps running. History lets you restore an earlier revision through the same gate. See
[preparation and admission](docs/specs/preparation-and-admission.md) and
[accepted history](docs/specs/accepted-history.md).

### Interpreter, execution and live updates

Modules run compiled or through the interpreter, chosen by configuration and source directives; a project can mix
both on one Solid runtime. Interpreted changes, server code included, preview while the edit streams, and
cancellation or refusal restores the accepted code. On delivery, matched signals and stores keep their values;
unmatched state starts fresh, and some changes need a reload. See [execution](docs/specs/execution.md) and
[client delivery](docs/specs/client-delivery.md).

![An edit replaces one NF node; the interpreter walks to it and the app updates while the count keeps its value](docs/assets/readme-live-update.svg)

### Data and server functions

Apps use Solid queries and actions with server functions. Collections declare fields and relationships in
TypeScript; schema changes pass the gate and are assessed against current data. SQLite is the default, with PGlite
and managed PostgreSQL on supported hosts. Restoring a source revision does not restore database rows. See
[data](docs/specs/data.md), [accounts](docs/specs/accounts.md), [access rules](docs/specs/access-rules.md) and
[storage](docs/specs/storage.md).

### Programs

Programs are separate applications mounted inside or attached to the main app, each with its own source, history
and admission path. They run through the interpreter and can use the parent's components and services: disposable
prototypes, generated forms, or private per-user extensions.

### The full stack in a browser

The browser sandbox runs the project service, server code and database in the tab, on a Node runtime adapted to
browser Workers. Browser storage keeps files, history and data between sessions, per browser profile; it does not
sync across devices. Model calls and external requests still use the network. See
[browser runtime](docs/specs/browser-runtime.md).

### Deployment and export

Deploy publishes a revision to Cloudflare Workers with a D1 database; later updates are explicit. Download app, or
`karst eject --native`, exports a revision as a TypeScript/Solid/Tailwind Vite project that runs outside the builder.
A full backup also keeps the browser project's history and data.

## Current limitations

Karst is pre-release and not production-ready. Its supported TypeScript/Solid dialect has constraints, and the
interpreter supports fewer forms than native JavaScript execution. Interpretation also adds overhead, making
compiled execution preferable for intensive computation. See the [dialect](docs/specs/dialect.md) and
[interpreter limits](docs/specs/interpreter-limits.md).

The browser runtime currently supports Chrome, Chromium and Firefox, with one running project per browser profile
and origin. It depends on browser storage, which can be cleared or evicted, and does not provide a complete Node
environment: native addons and arbitrary child processes are unavailable. See the
[browser runtime limits](docs/specs/browser-runtime.md#limits).

## Development

### Requirements

Linux (x64 or arm64), Node 24.15+ (24.x) or 26.x, and pnpm 11 or 12. macOS support (Intel and Apple Silicon) is not
yet fully verified.

### Create a local project

```sh
git clone https://github.com/gnovotny/karst && cd karst
pnpm install
pnpm release:local    # build and install the CLI globally
```

Then, from your projects directory:

```sh
karst create my-project && cd my-project
pnpm start
```

Open the printed URL to begin. [CLI reference](packages/cli/README.md).

### Commands

| Command              | Purpose                                             |
| -------------------- | --------------------------------------------------- |
| `pnpm spawn`         | Create and start a project under `.karst/projects/` |
| `pnpm spawn:box`     | Run the browser sandbox locally                     |
| `pnpm release:local` | Build and install the `karst` CLI globally          |
| `pnpm typecheck`     | Type-check every package                            |
| `pnpm lint`          | Lint with oxlint                                    |
| `pnpm format`        | Format with oxfmt                                   |
| `pnpm test`          | Run tests for the files changed in the working tree |
| `pnpm test:all`      | Run the full default test lane                      |

The [testing guide](docs/guides/testing.md) covers the slow and browser lanes CI also runs.

### Repository structure

| Path                                                                       | Purpose                                                     |
| -------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `packages/nf-core`, `nf-transform`, `nf-interpreter`, `atlas`, `crypto`    | NF/IR: normalization, identities and the interpreter        |
| `packages/authoring`, `nf-effects`, `ts-checker`                           | The gate: preparation, admission and accepted history       |
| `packages/authoring-surface`, `classifier`, `chat`                         | Agent tools, the request classifier and conversations       |
| `packages/project-service`, `app-host`, `server-operation`, `solid-kernel` | Project service, server execution and the Solid 2.0 runtime |
| `packages/client-compiler`, `client-runtime`, `browser-shell`              | Client delivery and the in-page runtime                     |
| `packages/helm`                                                            | The assistant panel                                         |
| `packages/db`, `auth`                                                      | Collections, access rules and accounts                      |
| `packages/catalog`, `style-engine`                                         | Templates, components, themes and styling                   |
| `packages/browser-runtime`                                                 | The browser sandbox's Node runtime                          |
| `packages/cli`, `karst`, `dependencies`, `os`                              | CLI, the release package, dependencies and OS ports         |
| `docs/specs`                                                               | Subsystem specifications, with a package-to-spec map        |

## Security

- Model credentials stay in the agent harness's own store; never in project state, logs, exports or backups.
- Project secrets in `.env` stay out of the agent harness's environment and out of exports.
- `agent.network` can limit the agent's own tools to an allowlist of URLs.
- The browser sandbox's HTTP relay sees requests as sent; WISP connections are TLS end to end.
- The gate is not a security review: do not blindly trust agent-written code.

## Technical documentation

The [specification index](docs/specs/README.md) follows the authoring loop and links to each subsystem's contracts,
implementation packages and conformance tests.

## Contributing

Read [AGENTS.md](AGENTS.md) before making changes. It defines the repository’s development workflow and applies to
human and AI contributors alike.

Use the [specification index](docs/specs/README.md) to find the relevant subsystem. Keep its spec aligned with behavior
changes, and follow the [testing guide](docs/guides/testing.md) to verify your work. Before opening a pull request, run:

```sh
pnpm format
pnpm lint
pnpm typecheck
pnpm test
```


## Acknowledgements

Karst builds on the following open-source projects. Licenses and full notices are in
[`NOTICE`](NOTICE) and [`docs/THIRD-PARTY-LICENSES.md`](docs/THIRD-PARTY-LICENSES.md).

### Foundations

- [Solid](https://github.com/solidjs/solid): the application framework, vendored and patched Solid 2.0 runtime, and
  cheatsheet adapted into agent guidance.
- [TypeScript](https://github.com/microsoft/TypeScript): parser and type-checker.
- [Kobalte](https://github.com/kobaltedev/kobalte): accessible Solid primitives under the catalog.
- [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) and
  [Lightning CSS](https://github.com/parcel-bundler/lightningcss): the styling engine.
- [Drizzle ORM](https://github.com/drizzle-team/drizzle-orm), [PGlite](https://github.com/electric-sql/pglite) and
  [node-postgres](https://github.com/brianc/node-postgres): the data layer.
- [SQLite](https://sqlite.org/) and [sqlite-wasm](https://github.com/sqlite/sqlite-wasm): the default application
  database and accepted history, including persistence in the browser.
- [Better Auth](https://github.com/better-auth/better-auth): auth, and the storage signing-key mechanics.
- [esbuild](https://github.com/evanw/esbuild), [Rolldown](https://github.com/rolldown/rolldown) and
  [Babel](https://github.com/babel/babel): compilation and bundling.
- [Vite](https://github.com/vitejs/vite): development and builds for exported applications.
- [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk): the agent tool surface.
- [Pi](https://github.com/earendil-works/pi): the default agent harness.
- [just-bash](https://github.com/vercel-labs/just-bash): the interpreter behind the agent's `bash` tool.
- [node-worker](https://github.com/HeyPuter/node-worker): forked to build Karst's browser Node runtime.
- [Node.js](https://github.com/nodejs/node): the native runtime and patched core source used in the browser.
  [epoxy-tls](https://github.com/MercuryWorkshop/epoxy-tls) supplies the browser runtime's relay networking.

### Ported or adapted

- [Solid UI](https://github.com/stefan-karger/solid-ui): the seed of some components, the theme and the UI Demo starter,
  with ancestry from [shadcn/ui](https://github.com/shadcn-ui/ui),
  [shadcn-solid](https://github.com/hngngn/shadcn-solid) and [tremor-raw](https://github.com/tremorlabs/tremor-raw).
- [TanStack Table](https://github.com/TanStack/table): its Solid adapter, ported to Solid 2 inside the catalog.
- [solid-motion](https://github.com/solidjs-community/solid-motion), [Formisch](https://github.com/open-circle/formisch)
  and [dnd-kit](https://github.com/clauderic/dnd-kit): ported to Solid 2 inside the catalog.
- [tweakcn](https://github.com/jnsahaj/tweakcn): the catalog's theme presets and their generator.
- [opencode](https://github.com/anomalyco/opencode): the streaming Markdown pipeline and view.
- [EmDash Build](https://github.com/emdash-cms/emdash-build): assistant panel and chat UI, agent guidance, attachment handling,
  the questions contract, and the original live-brief evaluation harness.
- [Dyad](https://github.com/dyad-sh/dyad): agent prompt passages and the CPU and memory collector used by the
  Resources tab on native hosts.
- [pim-agent](https://github.com/AaronCQL/pim-agent): the assistant panel's file tree, model, view and supporting tables.
- [OpenClaw](https://github.com/openclaw/openclaw): conversation versions with rewind and fork, the data table's row
  layout, the code-highlight palette, and composer prompt recall.
- [OpenAI Codex](https://github.com/openai/codex): the `apply_patch` edit language and its parser.
- [Payload](https://github.com/payloadcms/payload): Drizzle query operators and access-rule test scenarios.
- [filesystem-routing](https://github.com/solidjs/filesystem-routing) and [radix3](https://github.com/unjs/radix3):
  file-route conventions and HTTP route matching.
- [vivari](https://github.com/maitrungduc1410/vivari): Node runtime in the browser's loopback TCP handle.
- [Next.js](https://github.com/vercel/next.js) and [Vite](https://github.com/vitejs/vite): CLI dev-output formatting.
- [Melty Karts](https://github.com/clinuxrulz/melty-karts): an example game.

### Assets and data

- [Lucide](https://github.com/lucide-icons/lucide) and [Tabler Icons](https://github.com/tabler/tabler-icons): icons.
- [CSpell dictionaries](https://github.com/streetsidesoftware/cspell-dicts): spelling data for the classifier.

## License

AGPL-3.0-only. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
