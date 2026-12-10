import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, symlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createInterface as createPrompt } from "node:readline/promises";

import type { RuntimePaths } from "@karst/os";
import { nodeRuntimePaths } from "@karst/os/node";
import type { LocatedProjectRoot } from "@karst/project-service";

const ATTACHMENT_ID = /^paa1_[0-9a-f]{32}$/u;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ClaudeSessionChoice {
  readonly id: string;
  readonly profile: string;
  readonly modified: number;
  readonly inUse?: boolean;
}

export class ClaudeSessionSelectionError extends Error {
  constructor(
    readonly reason: "no-session" | "ambiguous" | "selection-unavailable",
    detail: string,
  ) {
    super(detail);
    this.name = "ClaudeSessionSelectionError";
  }
}

function profileParent(project: LocatedProjectRoot): string {
  return join(project.karstDirectory, "claude-session-profiles");
}

async function realDirectory(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path);
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Claude sees only this launch's durable session history, including its in-process /resume. */
export async function createClaudeSessionProfile(
  project: LocatedProjectRoot,
  attachmentId: string,
  ambient: Readonly<Record<string, string | undefined>>,
  paths: RuntimePaths = nodeRuntimePaths,
): Promise<string> {
  if (!ATTACHMENT_ID.test(attachmentId)) throw new Error("Claude attachment id is invalid");
  const profiles = profileParent(project);
  try {
    await mkdir(profiles, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!(await realDirectory(profiles)))
    throw new Error("Claude profile parent is not a real directory");
  const profile = join(profiles, attachmentId);
  await mkdir(profile, { mode: 0o700 });
  const configured = ambient.CLAUDE_CONFIG_DIR;
  const source =
    configured === undefined
      ? join(ambient.HOME || paths.homeDirectory(), ".claude")
      : isAbsolute(configured)
        ? configured
        : resolve(project.root, configured);
  // Only configuration and credentials are shared. Conversation state remains in this profile.
  for (const name of [".credentials.json", "settings.json"] as const) {
    const sourcePath = join(source, name);
    let info;
    try {
      info = await lstat(sourcePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!info.isFile() && !info.isSymbolicLink()) throw new Error(`Claude ${name} is not a file`);
    await symlink(sourcePath, join(profile, name), "file");
  }
  return profile;
}

async function fileSessionId(path: string, id: string, projectRoot: string): Promise<boolean> {
  const stream = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let count = 0;
  try {
    for await (const line of lines) {
      if (++count > 64 || line.length > 64 * 1024) break;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row === null || typeof row !== "object") continue;
      const entry = row as Record<string, unknown>;
      // Claude's own persisted row binds a file UUID to its project cwd.
      if (entry.sessionId === id && entry.cwd === projectRoot) return true;
    }
    return false;
  } finally {
    lines.close();
    stream.destroy();
  }
}

/** Only real JSONL files under this project's Karst-owned profiles enter the catalogue. */
export async function listClaudeSessions(
  project: LocatedProjectRoot,
): Promise<readonly ClaudeSessionChoice[]> {
  const parent = profileParent(project);
  if (!(await realDirectory(parent))) return [];
  const sessions: ClaudeSessionChoice[] = [];
  for (const profileEntry of await readdir(parent, { withFileTypes: true })) {
    if (!ATTACHMENT_ID.test(profileEntry.name) || !profileEntry.isDirectory()) continue;
    const profile = join(parent, profileEntry.name);
    const projects = join(profile, "projects");
    if (!(await realDirectory(profile)) || !(await realDirectory(projects))) continue;
    for (const projectEntry of await readdir(projects, { withFileTypes: true })) {
      if (!projectEntry.isDirectory()) continue;
      const projectPath = join(projects, projectEntry.name);
      if (!(await realDirectory(projectPath))) continue;
      for (const file of await readdir(projectPath, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const id = file.name.slice(0, -6);
        if (!SESSION_ID.test(id)) continue;
        const path = join(projectPath, file.name);
        if (!(await fileSessionId(path, id, project.root))) continue;
        const info = await lstat(path);
        sessions.push(Object.freeze({ id, profile, modified: info.mtimeMs }));
      }
    }
  }
  return Object.freeze(
    sessions.sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id)),
  );
}

export function latestClaudeSession(sessions: readonly ClaudeSessionChoice[]): ClaudeSessionChoice {
  if (sessions.length === 0)
    throw new ClaudeSessionSelectionError(
      "no-session",
      "there is no saved Claude conversation in this project",
    );
  if (sessions.some((session, index) => index > 0 && session.id === sessions[0]!.id)) {
    throw new ClaudeSessionSelectionError(
      "ambiguous",
      "the latest Claude conversation has more than one profile",
    );
  }
  if (sessions.length > 1 && sessions[0]!.modified === sessions[1]!.modified) {
    throw new ClaudeSessionSelectionError(
      "ambiguous",
      "the latest Claude conversation is ambiguous; choose one with --resume",
    );
  }
  return sessions[0]!;
}

export async function promptClaudeSession(
  choices: readonly ClaudeSessionChoice[],
  out: (line: string) => void,
): Promise<string> {
  if (choices.length === 0)
    throw new ClaudeSessionSelectionError(
      "no-session",
      "there is no saved Claude conversation in this project",
    );
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new ClaudeSessionSelectionError(
      "selection-unavailable",
      "--resume needs an interactive terminal",
    );
  }
  choices.forEach((choice, index) =>
    out(`${index + 1}. ${choice.id}${choice.inUse ? " [in use]" : ""}`),
  );
  const prompt = createPrompt({ input: process.stdin, output: process.stdout });
  let answer: string;
  try {
    answer = await prompt.question("Resume conversation number: ");
  } finally {
    prompt.close();
  }
  const index = Number(answer.trim()) - 1;
  if (!Number.isSafeInteger(index) || index < 0 || index >= choices.length) {
    throw new ClaudeSessionSelectionError(
      "selection-unavailable",
      "no Claude conversation was selected",
    );
  }
  return choices[index]!.id;
}
