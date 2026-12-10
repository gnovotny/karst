import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import type { LocatedProjectRoot } from "@karst/project-service";

import {
  createClaudeSessionProfile,
  latestClaudeSession,
  listClaudeSessions,
} from "../src/project/claude-session-profile.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("keeps each Claude launch's durable history private while sharing login configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-claude-profile-"));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  const source = join(root, "claude-config");
  await mkdir(karstDirectory);
  await mkdir(source);
  await writeFile(join(source, ".credentials.json"), "test-credentials");
  await writeFile(join(source, "settings.json"), "{}");
  await mkdir(join(source, "projects"));
  await writeFile(join(source, "projects", "existing-session.jsonl"), "existing history");
  const project: LocatedProjectRoot = {
    root,
    karstDirectory,
    configurationPath: join(root, "karst.config.json"),
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
  };
  const first = await createClaudeSessionProfile(project, `paa1_${"a".repeat(32)}`, {
    CLAUDE_CONFIG_DIR: source,
  });
  const second = await createClaudeSessionProfile(project, `paa1_${"b".repeat(32)}`, {
    CLAUDE_CONFIG_DIR: source,
  });

  expect(first).not.toBe(second);
  expect((await lstat(first)).mode & 0o777).toBe(0o700);
  expect((await lstat(join(first, ".credentials.json"))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(first, ".credentials.json"), "utf8")).toBe("test-credentials");
  expect(await readdir(first)).toEqual([".credentials.json", "settings.json"]);
  await mkdir(join(first, "projects"));
  await writeFile(join(first, "projects", "first-session.jsonl"), "durable conversation");
  expect(await readdir(second)).toEqual([".credentials.json", "settings.json"]);
  expect(await readFile(join(first, "projects", "first-session.jsonl"), "utf8")).toBe(
    "durable conversation",
  );
});

it("catalogues only matching project JSONL in real owned profile directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-claude-catalog-"));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  await mkdir(karstDirectory);
  const project: LocatedProjectRoot = {
    root,
    karstDirectory,
    configurationPath: join(root, "karst.config.json"),
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
  };
  const profile = await createClaudeSessionProfile(project, `paa1_${"c".repeat(32)}`, {});
  const projectDir = join(profile, "projects", "-encoded-project");
  await mkdir(projectDir, { recursive: true });
  const good = "11111111-1111-4111-8111-111111111111";
  const foreign = "22222222-2222-4222-8222-222222222222";
  const spoofed = "33333333-3333-4333-8333-333333333333";
  await writeFile(
    join(projectDir, `${good}.jsonl`),
    `${JSON.stringify({ type: "user", sessionId: good, cwd: root })}\n`,
  );
  await writeFile(
    join(projectDir, `${foreign}.jsonl`),
    `${JSON.stringify({ type: "user", sessionId: foreign, cwd: "/foreign" })}\n`,
  );
  await writeFile(
    join(projectDir, `${spoofed}.jsonl`),
    `${JSON.stringify({ type: "user", sessionId: good, cwd: root })}\n`,
  );
  await symlink(
    join(projectDir, `${good}.jsonl`),
    join(projectDir, "44444444-4444-4444-8444-444444444444.jsonl"),
  );
  const sessions = await listClaudeSessions(project);
  expect(sessions.map(({ id }) => id)).toEqual([good]);
  expect(latestClaudeSession(sessions)).toMatchObject({ id: good, profile });
});

it("refuses empty and tied latest Claude selections", () => {
  expect(() => latestClaudeSession([])).toThrowError(/no saved Claude/u);
  expect(() =>
    latestClaudeSession([
      { id: "a", profile: "/a", modified: 7 },
      { id: "b", profile: "/b", modified: 7 },
    ]),
  ).toThrowError(/ambiguous/u);
});
