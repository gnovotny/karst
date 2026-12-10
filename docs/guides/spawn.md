# Spawning a local project

Run a local disposable project with `pnpm spawn`. Add `--executor=interpreted|esm` to adjust the default execution mode.
These options also work with `--source` and `--example <name>`. When Herdr is available, two panes run
`karst start --port <port>` and `karst agent`; start's pane runs `cd -- <project> && karst start ...` in its shell, so
the line is in that shell's history for a restart. With `--source`, both commands are this checkout's
`tools/karst-source.mjs`, run by its path. `--no-credentials` starts the project without your saved credentials, to see
Helm with no provider configured: `karst start` reads Pi's files from an empty `<project>.pi-agent` directory
(`PI_CODING_AGENT_DIR`) instead of `~/.pi/agent`, and the Pi provider variables (`ANTHROPIC_API_KEY` and the rest) are
unset for it. A login made in that Helm is saved there; the agent pane keeps your credentials.

`--replay <name|path|project>` plays a recorded run instead of starting an agent: a name selects
`deploy/karstbox/replays/<name>.json`, a project folder (such as one under `.karst/projects/`) replays its finished run,
extracted in memory as `tools/replay/cli.mjs extract` writes it (only its first chat with a prompt: a replay starts from
the project's first revision), and anything else is a scenario file (`tools/replay/README.md`, Scenario). It creates a
fresh project from the scenario's starter, writes `.karst/state/replay.json` and opens Helm, which opens the project's
first chat on `karst-replay/replay`: Send plays each recorded prompt from the file with no model call. It combines with
`--source`, `--watch`, `--executor` and `--no-credentials`, and refuses `--example` and a prompt. It plays on past a
call whose result differs from the recording unless `--stop-on-divergence`; `--speed N` divides the recorded pace, and
`--bash-as-source` (a project folder only) replays its bash source writes as `source_edit` calls.

`--from-backup <backup.zip>` makes the project from a browser runtime "Download full backup" archive (a path from your
directory) with the installed release's `karst create <project> --from-backup <backup.zip>`, then starts it as above.
A refused backup fails spawn with the restore's diagnostic and leaves no project. It combines with `--executor` and
`--no-credentials`, and refuses `--example`, `--replay`, a prompt and `--source` (the restored lock names `karst`,
which a source start refuses).

Run the browser runtime locally with `pnpm spawn:box`. See the
[browser runtime package guide](../../packages/browser-runtime/README.md) for prerequisites and behavior.
