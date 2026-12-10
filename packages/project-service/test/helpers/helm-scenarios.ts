// Scripted Helm turns over real Pi and a real project service, with no paid model: the scripted
// Responses provider plays the model. One project, the empty starter's file pages, serves every
// scenario. Its app declares a `todo` collection whose three `archived` rows are written with the
// service stopped, so removing that value asks the person about misfit rows; its home page shows
// the tasks.
//
// Used by `helm-session-real-pi.test.ts` (recording, `KARST_RECORD_HELM_FIXTURES=1`) and by
// `helm-scenario-launch.ts` (a service to look at in Chrome). Recorded fixtures are
// `packages/chat/test/fixtures/pi-rpc-<scenario>.jsonl` (`helmScenarioFixturePath`).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Readable } from "node:stream";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

import { nodePiWorkerSpawn } from "../../src/pi-worker-host.js";
import { nodeProjectRootFileSystem, validateProjectRoot } from "../../src/index.js";
import { reserveLoopbackPort } from "../../src/local-process-lifecycle.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../../src/node-project-service.js";
import {
  installTestDependencies,
  installTestHelmExport,
  installTestReleasePackages,
  TEST_KARST_SOLID_PEER_EDGES,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_LIBRARY_PARTITION_STORE,
  TEST_RUNTIME_PACKAGE_ROOT,
} from "../project-dependencies-fixture.js";
import { sourceTreeHelmLaunch } from "./source-helm-launch.js";
import { embeddedTemplate, materializeTemplate } from "../../../cli/src/create.js";
import {
  SCRIPTED_PI_RESPONSES_MODEL,
  SCRIPTED_PI_RESPONSES_MODEL_REF,
  bridgeToolNames,
  createScriptedPiResponsesProvider,
} from "../../../cli/test/helpers/scripted-pi-responses-provider.js";
import {
  startScriptedPiResponsesServer,
  type ScriptedPiResponsesServer,
  type ScriptedPiResponsesTurn,
} from "../../../../tools/replay/scripted-provider.mjs";

export const HELM_SCENARIO_NAMES = [
  "saved",
  "refused-then-saved",
  "steer",
  "confirmation",
  "drafted",
] as const;
export type HelmScenarioName = (typeof HELM_SCENARIO_NAMES)[number];

export function isHelmScenarioName(value: string): value is HelmScenarioName {
  return (HELM_SCENARIO_NAMES as readonly string[]).includes(value);
}

/** Where a scenario's recorded Pi stdout lives; `state.test.ts` replays every file there. */
export function helmScenarioFixturePath(name: HelmScenarioName): string {
  return fileURLToPath(
    new URL(`../../../chat/test/fixtures/pi-rpc-${name}.jsonl`, import.meta.url),
  );
}

const APP_SOURCE = `import "./app.css";
import { collection } from "karst/db";
import { Router } from "./router";

export const Todo = collection("todo", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done", "archived"] },
});

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

const HOME_PAGE_PATH = "src/routes/index.tsx";

const HOME_SOURCE = `import { Tasks } from "../tasks";

export default function Home() {
  return (
    <main class="grid min-h-screen place-items-center">
      <Tasks />
    </main>
  );
}
`;

const TASKS_SOURCE = `export function Tasks() {
  return (
    <section class="p-4">
      <h1 class="text-2xl font-bold">Tasks</h1>
      <p>Write the plan.</p>
    </section>
  );
}
`;

/** Rows that hold `archived`, so removing that value misfits three rows. */
const SEEDED_TODOS = [
  ["a", "open"],
  ["b", "archived"],
  ["c", "archived"],
  ["d", "archived"],
] as const;

export interface HelmScenario {
  readonly name: HelmScenarioName;
  /** The first user message. The provider requires it; type it as is in Chrome. */
  readonly prompt: string;
  /** A user message steered into the run while the call that carries `steer` runs. */
  readonly steer?: string;
  readonly finalText: string;
  readonly finalThinking?: string;
  readonly turns: readonly ScriptedPiResponsesTurn[];
}

class ScenarioCheckError extends Error {
  override readonly name = "ScenarioCheckError";
}

function check(condition: boolean, detail: string, body: unknown): asserts condition {
  if (!condition) throw new ScenarioCheckError(`${detail}: ${JSON.stringify(body).slice(0, 2000)}`);
}

function read(id: string, path: string, extra: Partial<ScriptedPiResponsesTurn> = {}) {
  return {
    call: {
      id: `fc_${id}`,
      callId: `call_${id}`,
      name: "source_read",
      arguments: { target: { kind: "project" }, selections: [{ path }] },
    },
    expectResult: (body: Readonly<Record<string, unknown>>) =>
      check(body.outcome === "read", `source_read ${path} did not read`, body),
    ...extra,
  } satisfies ScriptedPiResponsesTurn;
}

function patch(
  id: string,
  lines: readonly string[],
  status: "saved" | "drafted" | "confirmation-required",
  extra: Partial<ScriptedPiResponsesTurn> = {},
) {
  return {
    call: {
      id: `fc_${id}`,
      callId: `call_${id}`,
      name: "apply_patch",
      arguments: { patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") },
    },
    expectResult: (body: Readonly<Record<string, unknown>>) => {
      check(body.status === status, `apply_patch ${id} is not ${status}`, body);
      if (status === "drafted") {
        check(
          Array.isArray(body.diagnostics) && body.diagnostics.length > 0,
          `apply_patch ${id} drafted without a diagnostic`,
          body,
        );
      }
    },
    ...extra,
  } satisfies ScriptedPiResponsesTurn;
}

export function helmScenario(name: HelmScenarioName): HelmScenario {
  switch (name) {
    case "saved":
      return {
        name,
        prompt: "Rename the Tasks heading to My tasks.",
        finalText: "The heading now reads My tasks.",
        turns: [
          patch(
            "rename_heading",
            [
              "*** Update File: src/tasks.tsx",
              "@@",
              '-      <h1 class="text-2xl font-bold">Tasks</h1>',
              '+      <h1 class="text-2xl font-bold">My tasks</h1>',
            ],
            "saved",
            { thinking: "A one-line change in src/tasks.tsx.", text: "Renaming the heading." },
          ),
        ],
      };
    case "refused-then-saved":
      // Plan section 1's trace: three reads, a gate-refused edit (drafted with a diagnostic),
      // the edit that saves, and a final sentence.
      return {
        name,
        prompt: "Add a due date to the Tasks page.",
        finalText: "The Tasks page now has a due date.",
        finalThinking: "The draft saved; done.",
        turns: [
          read("read_app", "src/app.tsx", {
            thinking: "The user wants a due date on the Tasks page. Read the app first.",
            text: "I'll read the app, the Tasks page and its styles.",
          }),
          read("read_tasks", "src/tasks.tsx"),
          read("read_css", "src/app.css"),
          patch(
            "due_number",
            [
              "*** Update File: src/tasks.tsx",
              "@@",
              " export function Tasks() {",
              '+  const due: number = "Friday";',
              "   return (",
              "@@",
              "       <p>Write the plan.</p>",
              "+      <p>Due {due}</p>",
            ],
            "drafted",
            { text: "Adding the due date." },
          ),
          patch(
            "due_string",
            [
              "*** Update File: src/tasks.tsx",
              "@@",
              " export function Tasks() {",
              '-  const due: number = "Friday";',
              '+  const due: string = "Friday";',
            ],
            "saved",
            {
              thinking: "The gate refused the type: a string is not a number.",
              text: "Fixing the type.",
            },
          ),
        ],
      };
    case "steer":
      return {
        name,
        prompt: "Add a footer to the app.",
        steer: "Make the footer say Made with Karst.",
        finalText: "The footer says Made with Karst.",
        turns: [
          read("read_home", HOME_PAGE_PATH, {
            text: "Reading the home page first.",
            steer: "Make the footer say Made with Karst.",
          }),
          patch(
            "footer",
            [
              "*** Add File: src/footer.tsx",
              "+export function Footer() {",
              '+  return <footer class="p-4 text-sm">Made with Karst</footer>;',
              "+}",
              `*** Update File: ${HOME_PAGE_PATH}`,
              "@@",
              ' import { Tasks } from "../tasks";',
              '+import { Footer } from "../footer";',
              "@@",
              "       <Tasks />",
              "+      <Footer />",
            ],
            "saved",
            { thinking: "The user steered: the footer text is Made with Karst." },
          ),
        ],
      };
    case "confirmation":
      return {
        name,
        prompt: "Remove the archived status.",
        finalText: "Three tasks are archived. Choose what happens to them before the change saves.",
        turns: [
          patch(
            "remove_archived",
            [
              "*** Update File: src/app.tsx",
              "@@",
              '-  status: { type: "enum", values: ["open", "done", "archived"] },',
              '+  status: { type: "enum", values: ["open", "done"] },',
            ],
            "confirmation-required",
            {
              thinking: "Removing an enum value can misfit stored rows.",
              text: "Removing archived from the status values.",
            },
          ),
        ],
      };
    case "drafted":
      return {
        name,
        prompt: "Show how many tasks are left.",
        finalText: "The count is drafted; it does not type-check yet.",
        turns: [
          patch(
            "left_count",
            [
              "*** Update File: src/tasks.tsx",
              "@@",
              " export function Tasks() {",
              '+  const left: number = "two";',
            ],
            "drafted",
            { text: "Adding the count." },
          ),
        ],
      };
  }
}

/**
 * The function tools the newest Pi launch attached, from its launch's bridge file. Read on each
 * provider request, so it follows whichever conversation launched Pi last.
 */
export function launchBridgeRoster(karstDirectory: string): readonly string[] {
  const agentDirectory = join(karstDirectory, "tmp", "agent");
  const launches = readdirSync(agentDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(agentDirectory, entry.name, "pi-mcp-bridge.json"))
    .filter((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    })
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  const newest = launches[0];
  if (newest === undefined) throw new Error(`no Pi launch bridge under ${agentDirectory}`);
  const bridge = JSON.parse(readFileSync(newest, "utf8")) as {
    readonly expectedTools: readonly { readonly name: string }[];
    readonly planTool?: boolean;
  };
  return bridgeToolNames(bridge);
}

interface HelmScenarioHolds {
  /** Holds the call that carries the scenario's steer, before its arguments end. */
  readonly steer?: () => Promise<void>;
  /** Holds the final answer after its headers: the turn stays running. */
  readonly final?: () => Promise<void>;
}

export interface HelmScenarioService {
  readonly service: RunningNodeProjectService;
  readonly karstDirectory: string;
  /** Starts this scenario's scripted provider and points Pi's next launch at it. */
  arm(name: HelmScenarioName, holds?: HelmScenarioHolds): Promise<ScriptedPiResponsesServer>;
  close(): Promise<void>;
}

async function waitServed(service: RunningNodeProjectService): Promise<void> {
  const deadline = Date.now() + 240_000;
  for (;;) {
    const status = await service.status();
    if (status.promotion.kind === "served" && status.application.kind === "active") return;
    if (Date.now() > deadline)
      throw new Error(`project did not serve: ${JSON.stringify(status).slice(0, 2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * The seeded project on a real service with service-owned Pi. `helm` installs the real
 * `karst/helm` panel in place of the stand-in, for Chrome. `onPiLaunch` receives each launched
 * Pi's stdout.
 */
export async function startHelmScenarioService(options: {
  readonly helm: boolean;
  readonly onPiLaunch?: (stdout: Readable) => void;
}): Promise<HelmScenarioService> {
  const cleanups: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  };
  try {
    const parent = await mkdtemp(join(tmpdir(), "karst-helm-scenarios-"));
    cleanups.push(() => rm(parent, { recursive: true, force: true }));
    const root = join(parent, "tasks-app");
    await materializeTemplate(
      root,
      embeddedTemplate(
        "tasks-app",
        `0.0.0-dev.g${"0".repeat(40)}`,
        "npm",
        "11.18.0",
        "http://127.0.0.1:1/",
        [],
        true,
        "empty",
      ),
    );
    await writeFile(join(root, "src/app.tsx"), APP_SOURCE);
    await writeFile(join(root, HOME_PAGE_PATH), HOME_SOURCE);
    await writeFile(join(root, "src/tasks.tsx"), TASKS_SOURCE);
    // The base URL is rewritten by `arm`, before each scenario's Pi launches.
    const provider = await createScriptedPiResponsesProvider({ baseUrl: "http://127.0.0.1:1/v1" });
    cleanups.push(() => rm(provider.root, { recursive: true, force: true }));
    const ambientEnv: Record<string, string | undefined> = {
      ...process.env,
      ...provider.environmentOverlay,
      KARST_PI_PRESENTATION_PROFILE: "direct",
    };
    const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
    await installTestReleasePackages(root);
    if (options.helm) await installTestHelmExport(root);
    const installed = await installTestDependencies(
      root,
      options.helm ? TEST_KARST_SOLID_PEER_EDGES : undefined,
    );
    const start = async () =>
      startNodeProjectService(
        found,
        { browserPort: await reserveLoopbackPort() },
        {
          projectDependencies: installed,
          installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
          installedLibraryPartitionStore: TEST_LIBRARY_PARTITION_STORE,
          serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
          pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
          localProcessReadinessTimeoutMs:
            TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
          helmLaunch: {
            ...sourceTreeHelmLaunch(),
            responseTimeoutMs: 240_000,
            ambientEnv,
            spawn: (command, env) => {
              // The production launch: a session of the Pi Worker.
              const child = nodePiWorkerSpawn(command, env);
              options.onPiLaunch?.(child.stdout);
              return child;
            },
          },
        },
      );
    // The first start creates the `todo` table; rows are written with the service stopped, as
    // the project database has one writer.
    const first = await start();
    try {
      await waitServed(first);
    } finally {
      await first.close();
    }
    const database = new DatabaseSync(join(found.karstDirectory, "runtime", "sqlite"));
    try {
      const insert = database.prepare("INSERT INTO todo (id, title, status) VALUES (?, ?, ?)");
      for (const [index, [title, status]] of SEEDED_TODOS.entries()) {
        insert.run(`${String(index + 1).repeat(8)}-0000-4000-8000-000000000000`, title, status);
      }
    } finally {
      database.close();
    }
    const service = await start();
    cleanups.push(() => service.close());
    await waitServed(service);
    // Helm reuses the terminal's remembered selection: here the scripted model.
    await writeFile(
      join(found.karstDirectory, "state", "agent-provider.json"),
      `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
      { mode: 0o600 },
    );
    let armed: ScriptedPiResponsesServer | undefined;
    cleanups.push(async () => {
      await armed?.close();
      armed = undefined;
    });
    return {
      service,
      karstDirectory: found.karstDirectory,
      async arm(name, holds = {}) {
        await armed?.close();
        armed = undefined;
        const scenario = helmScenario(name);
        const steered = new Set(
          scenario.turns.filter((turn) => turn.steer !== undefined).map((turn) => turn.call.callId),
        );
        const server = await startScriptedPiResponsesServer({
          model: SCRIPTED_PI_RESPONSES_MODEL,
          userPrompt: scenario.prompt,
          get expectedToolNames() {
            return launchBridgeRoster(found.karstDirectory);
          },
          turns: scenario.turns,
          finalAssistantText: scenario.finalText,
          ...(scenario.finalThinking === undefined
            ? {}
            : { finalThinking: scenario.finalThinking }),
          ...(holds.final === undefined ? {} : { beforeFinal: holds.final }),
          beforeArgumentsEnd: async (call) => {
            if (steered.has(call.callId)) await holds.steer?.();
          },
        });
        armed = server;
        const modelsPath = join(provider.agentDir, "models.json");
        const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
          providers: Record<string, { baseUrl: string }>;
        };
        for (const entry of Object.values(models.providers)) entry.baseUrl = server.baseUrl;
        await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
        return server;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
