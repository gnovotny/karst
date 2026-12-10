# Agent prompt export

Capture the current system prompt for a fresh `default` starter project
through the production project-service attachment path. No model is called and no release is installed.
The utility uses the repository's existing integration dependency/runtime fixtures, so this is a
local composition capture, not proof of an independently installed release.

From a checkout with frozen dependencies installed:

```sh
pnpm test:fixture:project-service-runtime
node tools/agent-prompt-export/run.mjs
```

The first command prepares the same runtime fixture used by project-service integration tests;
repeat it after changing its runtime inputs. The export command prints its output directory under
the system temporary directory. To choose a new destination:

```sh
node tools/agent-prompt-export/run.mjs --out /tmp/karst-prompt-export
```

The destination must not already exist. `--preset standard|reduced|program` selects the
conversation policy (default `standard`, as a Helm or application chat gets). `--terminal` shows a
terminal attachment instead, which is `standard` without the question tools. Otherwise the
exporter composes that preset's prompt from the startup material with the grant's own
rule (`conversationComposedPrompt` in `agent-composition.ts`), and the same attachment path compiles
it against the real attachment facts; `--program PROGRAM_ID` names the bound program
(default `dashboard`). `--instruction-set ID`, repeated once per option, composes with that
selection of instruction options, as a Helm chat created with it gets (default: the project's
selection, `[]` in a fresh starter): `--instruction-set coder --instruction-set probing`. An unknown
or repeated option, or two options of one group, refuses and lists the registered options, and
`--terminal` takes none, since a terminal attachment uses the project's. `--auth` sets `auth.enabled` in the temporary project's configuration, so the
capture shows the auth-enabled posture. The three outputs are:

- `system-prompt.md`: exact captured prompt bytes, without an added heading or final newline.
- `inventory.md`: composition source files, embedded blocks, advertised guidance, tools, selected
  configuration, accepted snapshot, checkout provenance, prompt/manifest digests, and rendered
  UTF-8 bytes per section and in total. Section sizes include separators and sum to the exact total.
- `manifest.json`: the separately supplied tool schemas (the preset's roster), without attachment
  credentials.

The exporter verifies the production attachment artifacts and their section-size receipt, reports
catalog/non-source/inline-source totals, and checks the written bytes against the captured digest. It
detaches and closes the service on success or handled failure, then removes its temporary project.
It does not rewrite prompt prose. Outputs stay outside the repository by default.

The exporter runs the service in `direct` boundary mode, as the other measurement tools do: a
Worker's input must be data, and the exporter passes a resolver function and the fixture's
lockfile, which the default `worker` mode refuses.

The launcher resolves pinned native fixture dependencies through their package-owned directories;
it does not install packages or add node_modules links to the checkout.
The fixture-backed implementation lives in `packages/cli/test/agent-prompt-export.mts`, under the
CLI package's existing typecheck and Solid declaration mappings.
