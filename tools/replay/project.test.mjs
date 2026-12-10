/** The start beyond a starter: files replace a source root, a database kind, a refused mode. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { applyStart, checkStart, profileEnv } from "./project.mjs";

/** A folder laid out as a starter writes one: `src/`, `public/` and `karst.config.json`. */
async function starterProject() {
  const project = mkdtempSync(join(tmpdir(), "replay-project-"));
  await fs.mkdir(join(project, "src/routes"), { recursive: true });
  await fs.mkdir(join(project, "public"));
  await fs.writeFile(join(project, "src/app.tsx"), "starter app");
  await fs.writeFile(join(project, "src/routes/index.tsx"), "starter home");
  await fs.writeFile(join(project, "public/logo.svg"), "<svg/>");
  await fs.writeFile(
    join(project, "karst.config.json"),
    `${JSON.stringify({ data: { database: { kind: "sqlite" } }, agent: {} }, null, 2)}\n`,
  );
  return project;
}

void test("start.files replaces the source roots it names and keeps the others", async (t) => {
  const project = await starterProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  await applyStart(project, { files: { "src/app.tsx": "recorded app", "src/x/y.ts": "y" } });
  assert.equal(readFileSync(join(project, "src/app.tsx"), "utf8"), "recorded app");
  assert.equal(readFileSync(join(project, "src/x/y.ts"), "utf8"), "y");
  assert.equal(existsSync(join(project, "src/routes/index.tsx")), false);
  assert.equal(existsSync(join(project, "public/logo.svg")), true);
});

void test("start.database sets the database kind only when it differs", async (t) => {
  const project = await starterProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const config = join(project, "karst.config.json");
  const before = readFileSync(config, "utf8");
  await applyStart(project, { starter: "empty", database: "sqlite" });
  assert.equal(readFileSync(config, "utf8"), before);
  await applyStart(project, { starter: "empty", database: "pglite" });
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), {
    data: { database: { kind: "pglite" } },
    agent: {},
  });
});

void test("a source mode other than folder refuses before anything is written", () => {
  checkStart({ starter: "empty", sourceMode: "folder" });
  assert.throws(
    () => checkStart({ starter: "empty", sourceMode: "history" }),
    /start\.sourceMode "history": a replay writes a folder-sourced project only/u,
  );
});

void test("a profiled service loads the work preload, marks every span and profiles only with cpu", () => {
  const spans = profileEnv(
    { NODE_OPTIONS: "--max-old-space-size=4096" },
    { output: "/o", cpu: false },
  );
  assert.match(
    spans.NODE_OPTIONS,
    /^--max-old-space-size=4096 --import=\S+\/work-counters\/preload\.mjs$/u,
  );
  assert.equal(existsSync(spans.NODE_OPTIONS.split("--import=")[1]), true);
  assert.deepEqual(
    [spans.KARST_WORK_OUTPUT, spans.KARST_WORK_SPAN_MARKS, spans.MALLOC_ARENA_MAX],
    ["/o/work", ".", "2"],
  );
  const cpu = profileEnv({}, { output: "/o", cpu: true });
  assert.match(
    cpu.NODE_OPTIONS,
    /^--import=\S+ --cpu-prof --cpu-prof-dir=\/o\/cpu --cpu-prof-interval=500$/u,
  );
});
