/**
 * The system prompt of every issued agent grant, kept beside `activity.log` so a run's prompt can
 * be read from the project directory. Diagnostic output only: nothing
 * reads a file back, so there is no index, pruning or schema.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ProjectActivityEmit } from "./activity.js";

/** `<karstDirectory>/logs/agent-prompts/<hex>.md` for a `sha256:<hex>` prompt digest. */
export function agentPromptLogPath(
  karstDirectory: string,
  promptDigest: `sha256:${string}`,
): string {
  return join(
    karstDirectory,
    "logs",
    "agent-prompts",
    `${promptDigest.slice("sha256:".length)}.md`,
  );
}

/**
 * Writes the grant's exact prompt bytes once per digest; an existing file is left as it is. Like
 * an activity log append, a failure is reported as one `note` and never fails the attach.
 */
export async function writeAgentPromptLog(
  karstDirectory: string,
  grant: { readonly prompt: string; readonly promptDigest: `sha256:${string}` },
  emit: ProjectActivityEmit,
): Promise<void> {
  const path = agentPromptLogPath(karstDirectory, grant.promptDigest);
  try {
    await mkdir(join(karstDirectory, "logs", "agent-prompts"), { recursive: true });
    try {
      await writeFile(path, grant.prompt, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } catch (error) {
    emit({
      kind: "note",
      component: "agent-prompt-log",
      level: "error",
      message: `agent prompt copy failed: ${error instanceof Error ? error.message : String(error)}`,
      detail: { path },
    });
  }
}
