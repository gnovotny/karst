/**
 * The parts of the agent prompt copy the real attach path cannot show: an existing file is left
 * alone, and a failed write is reported without failing the caller. `bootstrap-binding.test.ts`
 * and `helm-application-conversations-runtime.test.ts` prove the copy on real grants.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { digestAgentPromptBytes } from "@karst/authoring-surface/agent-prompt-compiler";

import type { ProjectActivityEventV1 } from "../src/activity.js";
import { agentPromptLogPath, writeAgentPromptLog } from "../src/agent-prompt-log.js";

const PROMPT = "You are the product agent.\n\nNo trailing newline";
const GRANT = { prompt: PROMPT, promptDigest: digestAgentPromptBytes(PROMPT) };

async function karstDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-prompt-log-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return join(root, ".karst");
}

describe("agent prompt copy", () => {
  it("leaves an existing file for the same digest as it is", async () => {
    const directory = await karstDirectory();
    const events: ProjectActivityEventV1[] = [];
    const path = agentPromptLogPath(directory, GRANT.promptDigest);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "already here");

    await writeAgentPromptLog(directory, GRANT, (event) => events.push(event));

    expect(await readFile(path, "utf8")).toBe("already here");
    expect(events).toEqual([]);
  });

  it("reports a failed write as one note and resolves", async () => {
    const directory = await karstDirectory();
    const events: ProjectActivityEventV1[] = [];
    // `logs` is a file, so the directory cannot be created.
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "logs"), "not a directory");

    await writeAgentPromptLog(directory, GRANT, (event) => events.push(event));

    expect(events).toEqual([
      {
        kind: "note",
        component: "agent-prompt-log",
        level: "error",
        message: expect.stringMatching(/^agent prompt copy failed: /u),
        detail: { path: agentPromptLogPath(directory, GRANT.promptDigest) },
      },
    ]);
  });
});
