/**
 * The `bash` protocol through the product agent's real tools (plan agent-bash-protocol, Gates B
 * and N): the pinned Pi, driven by a scripted Responses provider, runs `bash` against a real project
 * runtime whose agent network is an allowlist. One session explores, edits, repairs a `drafted`
 * script edit with `source_edit`, recovers a reply the proxy loses with `recover_write`,
 * previews a script and reaches the network through just-bash's native allowlist; Helm's
 * configuration route shows and changes the network rows. Lower layers own the runner, surface and
 * bridge matrices; this file proves they compose, and that no write is lost or applied twice,
 * from the accepted history.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

import {
  CONFIGURATION_COMMANDS_PATH,
  configurationSettingRestartPending,
  parseConfigurationReplyV1,
  type ConfigurationSettingV1,
  type ConfigurationStatusV1,
} from "@karst/helm/configuration-protocol";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";

import { nodeAgentCommandDependencies, runAgentCli } from "../../cli/src/project/agent-command.js";
import {
  SCRIPTED_PI_RESPONSES_MODEL,
  SCRIPTED_PI_RESPONSES_MODEL_REF,
  bridgeToolNames,
  createScriptedPiResponsesProvider,
} from "../../cli/test/helpers/scripted-pi-responses-provider.js";
import {
  startScriptedPiResponsesServer,
  type ScriptedPiFunctionCall,
  type ScriptedPiResponsesTurn,
} from "../../../tools/replay/scripted-provider.mjs";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { sourceTreeHelmLaunch } from "./helpers/source-helm-launch.js";

const require = createRequire(import.meta.url);
const REPLY_DROPPING_PROXY = fileURLToPath(
  new URL("../../cli/test/helpers/reply-dropping-agent-mcp-proxy.ts", import.meta.url),
);
/** A script carrying this comment loses its reply between the service and the Pi bridge. */
const DROP_MARKER = "karst-test-drop-reply";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  await cleanupLifecycle();
}, 120_000);

const APP =
  'import { LOG } from "./log";\nexport default function App() { return <main title="v0">{LOG.length}</main>; }\n';
const LOG = "export const LOG: string[] = [];\n";
/** One line per landed script write; each must appear in the accepted source exactly once. */
const LINE = {
  edit: 'export const stepEdit = "edit";',
  drafted: 'export const stepDrafted = "drafted";',
  dropped: 'export const stepDropped = "dropped";',
} as const;
const BODY = "allowed body\n";

type Json = Record<string, any>;

/** The Helm conversation's advertised roster, read from its live launch's bridge file. */
function developmentRoster(karstDirectory: string): readonly string[] {
  const directory = join(karstDirectory, "tmp", "agent");
  let entries: string[] = [];
  try {
    entries = readdirSync(directory);
  } catch {
    return [];
  }
  for (const entry of entries) {
    try {
      const bridge = JSON.parse(
        readFileSync(join(directory, entry, "pi-mcp-bridge.json"), "utf8"),
      ) as {
        readonly expectedTools: readonly { readonly name: string }[];
        readonly planTool?: boolean;
      };
      const names = bridgeToolNames(bridge);
      if (names.includes("bash")) return names;
    } catch {
      // Not a launch directory, or one being written.
    }
  }
  return [];
}

/** The accepted head's sequence and source, from accepted history. */
async function accepted(
  lane: Lane,
): Promise<{ readonly seq: number; readonly source: (path: string) => string }> {
  const snapshot = lane.session.acceptedSnapshot();
  const loaded = await lane.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const files = new Map(
    loaded.material.source.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)]),
  );
  return { seq: snapshot.head.seq, source: (path) => files.get(path) ?? "" };
}
const occurrences = (text: string, line: string) =>
  text.split("\n").filter((row) => row === line).length;

it("explores, edits, repairs a drafted edit, recovers a lost reply, previews and reaches the allowlisted network through bash in pinned Pi", async () => {
  const requests: string[] = [];
  const web = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "text/plain" }).end(BODY);
  });
  web.listen(0, "127.0.0.1");
  await once(web, "listening");
  cleanups.push(async () => {
    web.close();
    await once(web, "close");
  });
  const port = (web.address() as { port: number }).port;
  const allowedPrefix = `http://127.0.0.1:${port}/allowed/`;
  const deniedUrl = `http://127.0.0.1:${port}/denied/data.txt`;

  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/log.ts": LOG },
    {
      agent: {
        protocols: ["bash", "patch", "source-edit"],
        network: "allowlist",
        networkAllow: [allowedPrefix],
      },
    },
  );
  const lane = await startRuntime(fixture);
  await waitForServed(lane, 0);
  const start = await accepted(lane);

  const configuration = async (command: Json): Promise<ConfigurationStatusV1> => {
    const client = await browserClient(`http://127.0.0.1:${fixture.browserPort}/`);
    const answer = await fetch(
      `http://127.0.0.1:${fixture.browserPort}${CONFIGURATION_COMMANDS_PATH}`,
      {
        method: "POST",
        headers: {
          origin: `http://127.0.0.1:${fixture.browserPort}`,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        },
        body: JSON.stringify(command),
      },
    );
    const reply = parseConfigurationReplyV1(await answer.json());
    if (reply.outcome !== "status") throw new Error(JSON.stringify(reply));
    return reply;
  };
  const setting = (status: ConfigurationStatusV1, path: string): ConfigurationSettingV1 =>
    status.settings.find((row) => row.path === path)!;

  const run = (result: Json) => {
    expect(result.outcome, JSON.stringify(result)).toBe("ran");
    expect(result.rows).toHaveLength(1);
    return result.rows[0] as Json;
  };
  const steps: {
    readonly name: string;
    readonly args: Json;
    readonly textResult?: true;
    readonly check: (result: Json) => void;
    readonly after?: () => Promise<void>;
  }[] = [
    // 1. Explore: the draft, the saved files, the real application graph and guidance in one script.
    {
      name: "bash",
      args: {
        script:
          "rg -n 'title=' src/app.tsx\ncat /accepted/src/log.ts\n" +
          "jq -r 'type' /app/application.json\nls /guidance | grep -c '\\.md$'\n",
      },
      check: (result) => {
        const row = run(result);
        expect(row, JSON.stringify(row)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(row).not.toHaveProperty("edit");
        const [match, log, graph, topics] = row.stdout.split("\n");
        expect(match).toContain('title="v0"');
        expect(log).toBe(LOG.trimEnd());
        expect(graph).toBe("object");
        expect(Number(topics)).toBeGreaterThan(0);
      },
      after: async () => {
        expect((await accepted(lane)).seq).toBe(start.seq);
      },
    },
    // 2. Edit: the script's write set is submitted once and saved.
    {
      name: "bash",
      args: { script: `echo '${LINE.edit}' >> src/log.ts` },
      check: (result) => {
        expect(run(result).edit, JSON.stringify(result)).toMatchObject({
          status: "saved",
        });
      },
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 1);
        expect(occurrences(now.source("src/log.ts"), LINE.edit)).toBe(1);
      },
    },
    // 3. A script edit admission refuses stays in the draft; a `source_edit` repairs it without the script.
    {
      name: "bash",
      args: {
        script: `sed -i 's/title="v0"/title={}/' src/app.tsx && echo '${LINE.drafted}' >> src/log.ts`,
      },
      check: (result) => {
        expect(run(result).edit, JSON.stringify(result)).toMatchObject({
          status: "drafted",
        });
      },
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 1);
        expect(now.source("src/log.ts")).not.toContain(LINE.drafted);
      },
    },
    {
      name: "source_edit",
      args: {
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [{ oldText: "title={}", newText: 'title="v1"' }],
          },
        ],
      },
      check: (result) =>
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "saved",
        }),
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 2);
        expect(now.source("src/app.tsx")).toContain('title="v1"');
        expect(occurrences(now.source("src/log.ts"), LINE.drafted)).toBe(1);
      },
    },
    // 4. The proxy loses this reply after the service saved; recover_write settles it from the record.
    {
      name: "bash",
      args: { script: `echo '${LINE.dropped}' >> src/log.ts # ${DROP_MARKER}` },
      textResult: true,
      check: (result) => expect(result.text).toContain("bash call failed"),
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 3);
        expect(occurrences(now.source("src/log.ts"), LINE.dropped)).toBe(1);
      },
    },
    {
      name: "recover_write",
      args: {},
      check: (result) => {
        expect(result, JSON.stringify(result)).toMatchObject({
          outcome: "recovered",
          target: { kind: "project" },
          result: { status: "saved" },
        });
      },
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 3);
        expect(occurrences(now.source("src/log.ts"), LINE.dropped)).toBe(1);
      },
    },
    // 5. Dry run: the script's change is assessed and nothing is saved or drafted.
    {
      name: "bash",
      args: { dryRun: true, script: `sed -i 's/title="v1"/title="v2"/' src/app.tsx` },
      check: (result) => {
        expect(result, JSON.stringify(result)).toMatchObject({
          outcome: "previewed",
          exitCode: 0,
          changed: { created: [], deleted: [], updated: ["src/app.tsx"] },
        });
        expect(result.sourcePreview.items[0].after).toContain('title="v2"');
      },
      after: async () => {
        const now = await accepted(lane);
        expect(now.seq).toBe(start.seq + 3);
        expect(now.source("src/app.tsx")).toContain('title="v1"');
      },
    },
    // Gate N: a listed URL is fetched.
    {
      name: "bash",
      args: { script: `curl -s ${allowedPrefix}data.txt` },
      check: (result) => {
        // The model text carries no draft envelope; it is in structuredContent only.
        expect(result, JSON.stringify(result)).not.toHaveProperty("draft");
        const row = run(result);
        expect(row, JSON.stringify(row)).toMatchObject({ exitCode: 0, stdout: BODY });
        expect(row).not.toHaveProperty("edit");
        expect(requests).toEqual(["GET /allowed/data.txt"]);
      },
      after: async () => {
        // Helm shows the rows the running service enforces, and a change waits for a restart.
        const status = await configuration({ kind: "status" });
        expect(setting(status, "agent.network")).toMatchObject({
          kind: "choice",
          written: "allowlist",
          running: "allowlist",
        });
        expect(setting(status, "agent.networkAllow")).toMatchObject({
          kind: "list",
          written: [allowedPrefix],
          running: [allowedPrefix],
        });
        expect(status.settings.filter(configurationSettingRestartPending)).toEqual([]);
        const changed = await configuration({
          kind: "set",
          basis: status.digest,
          changes: [
            { path: "agent.network", value: "full" },
            {
              path: "agent.networkAllow",
              value: [allowedPrefix, `http://127.0.0.1:${port}/denied/`],
            },
          ],
        });
        expect(setting(changed, "agent.networkAllow")).toMatchObject({
          written: [allowedPrefix, `http://127.0.0.1:${port}/denied/`],
          running: [allowedPrefix],
        });
        expect(
          changed.settings.filter(configurationSettingRestartPending).map((row) => row.path),
        ).toEqual(["agent.network", "agent.networkAllow"]);
        expect(changed.drift.state).toBe("restart-required");
      },
    },
    // An unlisted URL is refused before any request, and the written change does not apply before a restart.
    {
      name: "bash",
      args: { script: `curl -sS ${deniedUrl}` },
      check: (result) => {
        const row = run(result);
        expect(row.exitCode, JSON.stringify(row)).not.toBe(0);
        expect(row.stderr).toMatch(/not allowed|denied/iu);
        expect(row).not.toHaveProperty("edit");
        expect(requests).toEqual(["GET /allowed/data.txt"]);
      },
    },
  ];
  const turns: ScriptedPiResponsesTurn[] = steps.map((step, index) => {
    const call: ScriptedPiFunctionCall = {
      id: `fc_${index}`,
      callId: `call_${index}`,
      name: step.name,
      arguments: step.args,
    };
    return {
      call,
      expectResult: (result: Json) => {
        step.check(result);
      },
      ...(step.textResult === undefined ? {} : { textResult: true }),
      ...(step.after === undefined ? {} : { afterResult: step.after }),
    };
  });
  const prompt = "Log each step in src/log.ts and retitle the app.";
  const server = await startScriptedPiResponsesServer({
    model: SCRIPTED_PI_RESPONSES_MODEL,
    userPrompt: prompt,
    turns,
    finalAssistantText: "Logged and retitled.",
    get expectedToolNames() {
      return developmentRoster(fixture.project.karstDirectory);
    },
  });
  cleanups.push(() => server.close());
  const scripted = await createScriptedPiResponsesProvider({ baseUrl: server.baseUrl });
  cleanups.push(() => rm(scripted.root, { recursive: true, force: true }));

  const errors: string[] = [];
  const failed = new Promise<never>((_, reject) => {
    const timer = setInterval(() => {
      if (server.failure !== undefined) {
        clearInterval(timer);
        reject(server.failure);
      }
    }, 200);
    cleanups.push(async () => clearInterval(timer));
  });
  const exit = await Promise.race([
    failed,
    runAgentCli(["--harness", "pi", "--model", SCRIPTED_PI_RESPONSES_MODEL_REF, prompt], {
      ...nodeAgentCommandDependencies(),
      ...sourceTreeHelmLaunch(),
      cwd: fixture.project.root,
      agentMcpProxyLaunch: () =>
        Object.freeze({
          command: process.execPath,
          args: Object.freeze([
            "--import",
            require.resolve("tsx"),
            REPLY_DROPPING_PROXY,
            DROP_MARKER,
          ]),
        }),
      ambientEnv: { ...process.env, ...scripted.environmentOverlay },
      io: { out() {}, error: (message) => errors.push(message) },
      launchProvider(command) {
        const child = spawn(scripted.pi.command, [...command.argv, "--mode", "json"], {
          cwd: command.cwd,
          env: { ...process.env, ...scripted.environmentOverlay, ...command.environmentOverlay },
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.stdin.end();
        // Pi's JSON event stream is large; an unread pipe fills and blocks Pi mid-journey.
        child.stdout.resume();
        child.stderr.resume();
        const wait = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code, signal) => resolve({ code, signal }));
          },
        );
        return {
          pid: child.pid,
          wait,
          kill: (signal?: NodeJS.Signals) => {
            child.kill(signal);
          },
        };
      },
    }),
  ]);
  if (server.failure !== undefined) throw server.failure;
  expect(exit, errors.join("\n")).toBe(0);
  server.assertComplete();
  expect(server.calls.map((call) => call.name)).toEqual(steps.map((step) => step.name));
  // No write was lost or applied twice: three saves landed, each script line once.
  const end = await accepted(lane);
  expect(end.seq).toBe(start.seq + 3);
  for (const line of Object.values(LINE))
    expect(occurrences(end.source("src/log.ts"), line), line).toBe(1);
}, 240_000);
