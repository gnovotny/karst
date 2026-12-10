// One real `karst start --host 0.0.0.0` on a surfaces fixture, with the real Helm panel and a real Pi
// on a scripted model, and one Chrome that resolves `lanName` to it: the stack the auth browser
// journeys share.
import { realpath, rm } from "node:fs/promises";
import { chromium, type Browser } from "playwright";
import { nodeProjectRootFileSystem, type ValidatedProjectRoot } from "@karst/project-service";
import {
  startNodeProjectService,
  type StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { runStartCli } from "../../src/project/commands.js";
import { createColors } from "../../src/project/dev-output.js";
import { createScriptedPiResponsesProvider } from "./scripted-pi-responses-provider.js";
import { TEST_NODE_PROJECT_SERVICE_DEPENDENCIES } from "../../../project-service/test/project-dependencies-fixture";
import type {
  ConversationProvider,
  SurfacesFixture,
} from "../../../project-service/test/helpers/program-surfaces.js";
import { sourceTreeHelmLaunch } from "../../../project-service/test/helpers/source-helm-launch.js";

export interface AuthProject {
  readonly root: string;
  readonly port: number;
  readonly origin: string;
  readonly browser: Browser;
  /** Everything `karst start` printed. */
  readonly output: readonly string[];
  readonly errors: readonly string[];
  /** How many `control:` lines it printed: one per start, so more than one means a restart. */
  startBlocks(): number;
  /** Closes Chrome and the service, and removes the scripted Pi. */
  stop(): Promise<void>;
}

export async function startAuthProject(input: {
  readonly fixture: SurfacesFixture;
  readonly provider: ConversationProvider;
  readonly lanName: string;
}): Promise<AuthProject> {
  const { fixture, provider, lanName } = input;
  const root = await realpath(fixture.project.root);
  const port = fixture.browserPort;
  const output: string[] = [];
  const errors: string[] = [];
  let startBlocks = 0;
  const scripted = await createScriptedPiResponsesProvider({ baseUrl: provider.baseUrl });
  const closeScripted = () => rm(scripted.root, { recursive: true, force: true });
  const startTestService = (found: ValidatedProjectRoot, service: StartNodeProjectServiceInput) =>
    startNodeProjectService(found, service, {
      projectDependencies: fixture.installed,
      installedRuntimePackageRoot:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
      serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
      pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      localProcessReadinessTimeoutMs:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
      helmLaunch: {
        ...sourceTreeHelmLaunch(),
        responseTimeoutMs: 240_000,
        ambientEnv: { ...process.env, ...scripted.environmentOverlay },
      },
    });
  let shutdown: () => void = () => undefined;
  const halted = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  let ended!: Promise<number>;
  const started = new Promise<void>((resolve) => {
    ended = runStartCli(["--port", String(port), "--host", "0.0.0.0"], {
      cwd: root,
      projectFs: nodeProjectRootFileSystem,
      controlChannel: nodeDuplexChannel,
      waitForShutdown: () => ({ wait: halted, cancel: () => undefined }),
      startProjectService: startTestService,
      io: {
        out: (line) => {
          output.push(line);
          if (!line.startsWith("control: ")) return;
          startBlocks += 1;
          resolve();
        },
        error: (line) => errors.push(line),
      },
      activityOutput: { colors: createColors(false) },
    });
    ended.catch(() => undefined);
  });
  const stopService = async () => {
    shutdown();
    await ended;
    await closeScripted();
  };
  let browser: Browser;
  try {
    // A start that ends or stalls before its `control:` line printed has its reason in its lines.
    const startLines = () => [...output, ...errors].join("\n");
    let stalled: NodeJS.Timeout | undefined;
    await Promise.race([
      started,
      ended.then((code) => {
        throw new Error(`karst start ended ${String(code)}:\n${startLines()}`);
      }),
      new Promise<never>((_, reject) => {
        stalled = setTimeout(
          () => reject(new Error(`karst start did not finish:\n${startLines()}`)),
          200_000,
        );
      }),
    ]);
    clearTimeout(stalled);
    browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox", `--host-resolver-rules=MAP ${lanName} 127.0.0.1`],
    });
  } catch (error) {
    await stopService().catch(() => undefined);
    throw error;
  }
  return {
    root,
    port,
    origin: `http://${lanName}:${String(port)}`,
    browser,
    output,
    errors,
    startBlocks: () => startBlocks,
    async stop() {
      await browser.close();
      await stopService();
    },
  };
}
