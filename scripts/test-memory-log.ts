// Under KARST_TEST_MEMORY_LOG (vitest.shared.ts `sharedSetupFiles`): a line when this setup
// file loads (before the test file's imports), when the test file starts and when it ends, so
// scripts/test-memory-sample.mjs can attribute the worker's process tree to the file.
// `maxRssMB` is this worker's own peak, without its children.
import { appendFileSync } from "node:fs";

import { afterAll, beforeAll } from "vitest";

const log = process.env.KARST_TEST_MEMORY_LOG!;
let file = "";

function record(event: "load" | "start" | "end", extra: Record<string, unknown> = {}): void {
  appendFileSync(
    log,
    `${JSON.stringify({ t: Date.now(), pid: process.pid, file, event, ...extra })}\n`,
  );
}

record("load");

// Vitest 4 hands the suite as the second argument; the first must be a destructured context.
// oxlint-disable-next-line eslint/no-empty-pattern -- Vitest requires the destructured context argument
beforeAll(({}, suite) => {
  file = "filepath" in suite ? suite.filepath : suite.file.filepath;
  record("start");
});

afterAll(() => {
  record("end", { maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024) });
});
