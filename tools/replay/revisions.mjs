/**
 * `revisions PROJECT --output FILE`: every accepted revision of the project's history, written as
 * JSON. README.md in this folder, "Revisions", states the format.
 */
import { existsSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import { readRevisions } from "./finished-run.mjs";

const USAGE = "usage: revisions PROJECT --output FILE";

/**
 * Runs `revisions` on `argv`; resolves to the exit code. A usage fault throws. `read` reads the
 * project's revisions (`readRevisions`).
 */
export async function main(argv, { read = readRevisions } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { output: { type: "string" } },
  });
  if (positionals.length !== 1 || values.output === undefined) throw new Error(USAGE);
  const project = resolve(positionals[0]);
  const output = resolve(values.output);
  const inside = relative(project, output);
  // A file in a folder-sourced project would be read as its source.
  if (!(inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)))
    throw new Error(`${output} is inside the project; revisions writes nothing into it`);
  if (existsSync(output)) throw new Error(`${output} exists; revisions never overwrites a file`);
  const revisions = await read(project);
  writeFileSync(output, `${JSON.stringify(revisions)}\n`, { flag: "wx" });
  for (const revision of revisions)
    process.stdout.write(
      `${String(revision.sequence)} ${revision.origin} ${new Date(revision.acceptedAt).toISOString()} ${String(Object.keys(revision.files).length)} files\n`,
    );
  process.stdout.write(`wrote ${output}\n`);
  return 0;
}
