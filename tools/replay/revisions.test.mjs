/** `revisions`: what it writes and prints, and what it refuses. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { main } from "./revisions.mjs";

const revisions = [
  { sequence: 0, origin: "opening", acceptedAt: 0, files: { "src/app.tsx": "a" } },
  {
    sequence: 1,
    origin: "agent",
    acceptedAt: 60000,
    files: { "src/app.tsx": "b", "src/x.ts": "c" },
  },
];

void test("it writes the revisions as JSON and prints one line each; it refuses an existing output or one in the project", async () => {
  const folder = mkdtempSync(join(tmpdir(), "karst-replay-revisions-"));
  try {
    const project = join(folder, "project");
    mkdirSync(project);
    const output = join(folder, "revisions.json");
    const read = async (path) => {
      assert.equal(path, project);
      return revisions;
    };
    const printed = [];
    const write = process.stdout.write;
    process.stdout.write = (text) => printed.push(text);
    try {
      assert.equal(await main([project, "--output", output], { read }), 0);
    } finally {
      process.stdout.write = write;
    }
    assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), revisions);
    assert.deepEqual(printed.slice(0, 2), [
      "0 opening 1970-01-01T00:00:00.000Z 1 files\n",
      "1 agent 1970-01-01T00:01:00.000Z 2 files\n",
    ]);
    await assert.rejects(
      main([project, "--output", output], { read }),
      /exists; revisions never overwrites/u,
    );
    const inProject = join(project, "revisions.json");
    await assert.rejects(
      main([project, "--output", inProject], { read }),
      /is inside the project/u,
    );
    assert.equal(existsSync(inProject), false);
    await assert.rejects(main([project], { read }), /usage: revisions PROJECT --output FILE/u);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
