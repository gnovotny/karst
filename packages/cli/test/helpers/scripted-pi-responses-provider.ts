/**
 * Test-only Pi provider registration and installed `karst agent` spawn.
 * Production argv stays with the CLI: this only supplies PI_CODING_AGENT_DIR/models.json
 * and piped stdin so Pi enters print mode because stdio is not a TTY.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { UPDATE_PLAN_TOOL_NAME } from "@karst/authoring-surface/plan-tool";

/**
 * The granted tools plus the Pi-local `update_plan` a launch's `pi-mcp-bridge.json` names: its
 * `expectedTools`, and `update_plan` when it sets `planTool`.
 */
export function bridgeToolNames(bridge: {
  readonly expectedTools: readonly { readonly name: string }[];
  readonly planTool?: boolean;
}): readonly string[] {
  const names = bridge.expectedTools.map(({ name }) => name);
  return bridge.planTool === true ? [...names, UPDATE_PLAN_TOOL_NAME] : names;
}

const SCRIPTED_PI_RESPONSES_PROVIDER = "karst-t5-scripted" as const;
export const SCRIPTED_PI_RESPONSES_MODEL = "replace-function" as const;
const SCRIPTED_PI_RESPONSES_REASONING_MODEL = "reasoning-function" as const;
/** The scripted model that takes images: Pi sends it image blocks instead of its text placeholder. */
export const SCRIPTED_PI_RESPONSES_VISION_MODEL = "vision-function" as const;
export const SCRIPTED_PI_RESPONSES_MODEL_REF =
  `${SCRIPTED_PI_RESPONSES_PROVIDER}/${SCRIPTED_PI_RESPONSES_MODEL}` as const;
export const SCRIPTED_PI_RESPONSES_VISION_MODEL_REF =
  `${SCRIPTED_PI_RESPONSES_PROVIDER}/${SCRIPTED_PI_RESPONSES_VISION_MODEL}` as const;
export const SCRIPTED_PI_RESPONSES_API_KEY = "sk-karst-t5-scripted" as const;

interface PinnedPi {
  readonly command: string;
  readonly directory: string;
}

export interface ScriptedPiResponsesProvider {
  readonly root: string;
  readonly home: string;
  readonly agentDir: string;
  readonly environmentOverlay: NodeJS.ProcessEnv;
  readonly modelRef: typeof SCRIPTED_PI_RESPONSES_MODEL_REF;
  readonly pi: PinnedPi;
}

export interface SpawnedInstalledKarstAgent {
  readonly child: ChildProcess;
  readonly wait: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  stdout(): string;
  stderr(): string;
}

/** The CLI package's own `pi` dependency; its version is whatever the lockfile installs. */
function requirePinnedPi(): PinnedPi {
  const command = join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/.bin/pi");
  return Object.freeze({ command, directory: dirname(command) });
}

export async function createScriptedPiResponsesProvider(input: {
  readonly baseUrl: string;
  readonly path?: string;
}): Promise<ScriptedPiResponsesProvider> {
  const ambientPath = input.path ?? process.env.PATH ?? "";
  const pi = requirePinnedPi();
  const root = await mkdtemp(join(tmpdir(), "karst-t5-scripted-pi-"));
  const home = join(root, "home");
  const agentDir = join(root, "pi-agent");
  await mkdir(home, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const overlayPath = `${pi.directory}:${ambientPath}`;
  await writeFile(
    join(agentDir, "models.json"),
    `${JSON.stringify(
      {
        providers: {
          [SCRIPTED_PI_RESPONSES_PROVIDER]: {
            baseUrl: input.baseUrl,
            api: "openai-responses",
            apiKey: SCRIPTED_PI_RESPONSES_API_KEY,
            compat: {
              supportsDeveloperRole: false,
              supportsReasoningEffort: true,
              supportsOpenAIGrammarTools: false,
              supportsStore: false,
              supportsStrictMode: false,
            },
            models: [
              {
                id: SCRIPTED_PI_RESPONSES_MODEL,
                name: "Karst T5 scripted function-tool model",
                reasoning: false,
                input: ["text"],
                contextWindow: 128000,
                maxTokens: 16384,
              },
              {
                id: SCRIPTED_PI_RESPONSES_REASONING_MODEL,
                name: "Karst T6 scripted reasoning model",
                reasoning: true,
                input: ["text"],
                contextWindow: 128000,
                maxTokens: 16384,
              },
              {
                id: SCRIPTED_PI_RESPONSES_VISION_MODEL,
                name: "Karst scripted vision model",
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 128000,
                maxTokens: 16384,
              },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  return Object.freeze({
    root,
    home,
    agentDir,
    modelRef: SCRIPTED_PI_RESPONSES_MODEL_REF,
    pi,
    environmentOverlay: Object.freeze({
      PATH: overlayPath,
      HOME: home,
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      OPENAI_API_KEY: SCRIPTED_PI_RESPONSES_API_KEY,
    }),
  });
}

export function spawnInstalledKarstAgent(input: {
  readonly localBin: string;
  readonly projectPath: string;
  readonly model: string;
  readonly reasoning: "low";
  readonly env: NodeJS.ProcessEnv;
  readonly prompt: string;
}): SpawnedInstalledKarstAgent {
  const child = spawn(
    input.localBin,
    ["agent", "--harness", "pi", "--model", input.model, "--reasoning", input.reasoning],
    {
      cwd: input.projectPath,
      env: input.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
  child.stdin?.write(input.prompt.endsWith("\n") ? input.prompt : `${input.prompt}\n`);
  child.stdin?.end();
  const wait = new Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return Object.freeze({
    child,
    wait,
    stdout() {
      return Buffer.concat(stdoutChunks).toString("utf8");
    },
    stderr() {
      return Buffer.concat(stderrChunks).toString("utf8");
    },
  });
}
