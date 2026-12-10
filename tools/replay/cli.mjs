#!/usr/bin/env node
/**
 * Replays a finished agent run. README.md in this folder states each command.
 *
 *   node tools/replay/cli.mjs show PROJECT [--conversation ID] [--transcript] [--prompt]
 *   node tools/replay/cli.mjs extract PROJECT --output FILE [--conversation ID] [--rebase-start ...] [--curated ...] [--bash-as-source]
 *   node tools/replay/cli.mjs revisions PROJECT --output FILE
 *   node tools/replay/cli.mjs trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] ...
 *   node tools/replay/cli.mjs run FILE --output NEW_DIR [--driver helm|agent] ...
 *   node tools/replay/cli.mjs compare BASE_DIR NEW_DIR
 *
 * Each command is a module beside this file that exports `main(argv)`, resolving to the exit code.
 */
import { pathToFileURL } from "node:url";

const USAGE = Object.freeze({
  show: "show PROJECT [--conversation ID] [--transcript] [--prompt]",
  extract:
    "extract PROJECT --output FILE [--conversation ID] [--rebase-start [--starter NAME]] [--curated [--title TEXT --description TEXT]] [--bash-as-source]",
  revisions: "revisions PROJECT --output FILE",
  trim: "trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] [--write-ms N] [--shown-write-ms N --report FILE]",
  run: "run FILE --output NEW_DIR [--driver helm|agent] ...",
  compare: "compare BASE_DIR NEW_DIR",
});

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  if (!Object.hasOwn(USAGE, command ?? "")) {
    process.stderr.write(
      `usage:\n${Object.values(USAGE)
        .map((line) => `  node tools/replay/cli.mjs ${line}\n`)
        .join("")}`,
    );
    return 2;
  }
  const module = await import(`./${command}.mjs`);
  return (await module.main(argv)) ?? 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(`replay: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
