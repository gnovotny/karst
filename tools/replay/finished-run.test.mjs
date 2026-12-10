/** The readers of a finished run: the activity log's clock, the `.env` keys and values. */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { fixtureProject } from "./fixture-project.mjs";
import { readActivityLog, readEnv } from "./finished-run.mjs";

// The fixture's log was stamped at UTC+1; a host zone with another offset (UTC+13 in January)
// shows that the offset comes from the log, not from this host.
process.env.TZ = "Pacific/Auckland";

const project = fixtureProject();
test.after(() => rmSync(project, { recursive: true, force: true }));

void test("activity-log stamps read in the recording host's offset, whatever this host's zone", () => {
  assert.equal(new Date(2026, 0, 1).getTimezoneOffset(), -13 * 60, "the test runs at UTC+13");
  const lines = readActivityLog(project);
  const serving = lines.find((line) => line.message.startsWith("revision 1 serving"));
  // Stamped 11:00:12 at UTC+1; the `agent-turn: finished` line gives the offset.
  assert.equal(new Date(serving.at).toISOString(), "2026-01-01T10:00:12.000Z");
  assert.deepEqual(serving.detail, { record: "aprr3_b3:f1", revisionId: "apr2_b3:f1" });
  assert.equal(serving.mark, "✓");
  assert.equal(
    lines.find((line) => line.message === "agent editing: Studio edits wait")?.detail,
    undefined,
  );
});

void test(".env pairs: comments skipped, quotes and export stripped, empty and repeated kept", () => {
  writeFileSync(
    join(project, ".env"),
    "# note\nexport A=\"one two\"\nB='x=y'\nC=\n\nD = plain \nA=second\n",
  );
  assert.deepEqual(readEnv(project), [
    ["A", "one two"],
    ["B", "x=y"],
    ["C", ""],
    ["D", "plain"],
    ["A", "second"],
  ]);
  rmSync(join(project, ".env"));
  assert.equal(readEnv(project), undefined);
});
