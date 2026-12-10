import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const fixture = fileURLToPath(new URL("./fixtures/pglite-checkpoint.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "karst-pglite-checkpoint-"));
const seed = join(root, "seed");
const store = ".karst-pglite-" + "3".repeat(32);
let next = 0;
function run(mode: string, directory: string, stage?: string) {
  const result = spawnSync(
    process.execPath,
    [fixture, mode, directory, ...(stage ? [stage] : [])],
    { encoding: "utf8", timeout: 30_000 },
  );
  expect(result.status, result.stderr || result.error?.message).toBe(stage ? 73 : 0);
}
function copy() {
  const directory = join(root, String(++next));
  cpSync(seed, directory, { recursive: true });
  return directory;
}
beforeAll(() => {
  run("seed", seed);
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

it.each([
  "state.checkpoint.json:truncate",
  "state.checkpoint.json:partial-write",
  "state.checkpoint.json:write",
  "state.checkpoint.json:flush",
  "state.txt:truncate",
  "state.txt:partial-write",
  "state.txt:write",
  "state.txt:flush",
  "state.checkpoint.json:before-remove",
  "state.checkpoint.json:after-remove",
])(
  "reopens acknowledged rows and replayed namespace after abrupt checkpoint cut at %s",
  (stage) => {
    const directory = copy();
    run("checkpoint", directory, stage);
    run("reopen", directory);
  },
  60_000,
);

it.each([
  "state.txt:truncate",
  "state.txt:partial-write",
  "state.txt:write",
  "state.txt:flush",
  "state.checkpoint.json:before-remove",
])(
  "survives another termination during checkpoint recovery at %s",
  (stage) => {
    const directory = copy();
    run("checkpoint", directory, "state.txt:truncate");
    run("recover", directory, stage);
    run("reopen", directory);
  },
  90_000,
);

it("keeps a valid primary and its newer journal authoritative over an older backup", () => {
  const directory = copy();
  writeFileSync(
    join(directory, store, "state.checkpoint.json"),
    readFileSync(join(directory, "old-state.txt")),
  );
  run("reopen", directory);
});

it("refuses a short primary write before deleting its backup, then recovers committed rows", () => {
  const directory = copy();
  run("short", directory, "state.txt:short-write");
  run("reopen", directory);
});

it.each([false, true])(
  "refuses malformed legacy state without inventing an empty database (partial backup: %s)",
  (backup) => {
    const directory = copy();
    writeFileSync(join(directory, store, "state.txt"), "{");
    if (backup) writeFileSync(join(directory, store, "state.checkpoint.json"), "{");
    run("refused", directory);
    expect(readFileSync(join(directory, store, "state.txt"), "utf8")).toBe("{");
  },
);
