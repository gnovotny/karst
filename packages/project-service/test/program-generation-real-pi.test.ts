/** Real pinned Pi, standard fixed source grammar and production preview delivery. */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { nodeAgentCommandDependencies, runAgentCli } from "../../cli/src/project/agent-command.js";
import { createProjectBrowserTransport } from "../../browser-shell/src/project-browser-transport.js";
import { ownProjectBrowserBootstrapV1 } from "../../browser-shell/src/project-bootstrap-protocol.js";
import { PREVIEW_PATH_V1, ownPreviewResponseV1 } from "../../browser-shell/src/preview-protocol.js";
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import {
  INTERPRETED_HAVE_HEADER_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
} from "@karst/browser-shell/project-browser-protocol";
import { decodeNfSuccessorV1 } from "@karst/nf-core";
import { conversationPolicyV1 } from "../src/conversation-policy.js";

import {
  SCRIPTED_PI_RESPONSES_MODEL,
  SCRIPTED_PI_RESPONSES_MODEL_REF,
  bridgeToolNames,
  createScriptedPiResponsesProvider,
} from "../../cli/test/helpers/scripted-pi-responses-provider.js";
import {
  startScriptedPiResponsesServer,
  type ScriptedPiResponsesPlan,
  type ScriptedPiResponsesServer,
} from "../../../tools/replay/scripted-provider.mjs";
import {
  browserClient,
  cleanupLifecycle,
  eligibleAt,
  lifecycleFixture,
  opened,
  selectorOf,
  releaseHeaders,
  startRuntime,
  waitForServed,
  type Client,
  type Lane,
} from "./helpers/program-lifecycle.js";
import {
  sourceTreeAgentMcpProxyLaunch,
  sourceTreeHelmLaunch,
} from "./helpers/source-helm-launch.js";
import { nodePiWorkerSpawn } from "../src/pi-worker-host.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  await cleanupLifecycle();
}, 120_000);

const APP =
  'import { Badge } from "./shared";\nexport default function App() { return <main><Badge label="app" /></main>; }\n';
const SHARED =
  'export function Badge(props: { label: string }) { return <b class="badge">{props.label}</b>; }\n';

const submitCall = (callId: string, programId: string, source: string) => ({
  id: `fc_${callId}`,
  callId: `call_${callId}`,
  name: "source_edit",
  arguments: { files: [{ kind: "write", path: `karst-programs/${programId}/Main.tsx`, source }] },
});

/** Pi's RPC stdout lines, one record per child, in launch order. */
interface PiChild {
  readonly stdout: Buffer[];
}
const lines = (child: PiChild) =>
  Buffer.concat(child.stdout)
    .toString("utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, any>);

/** The program conversation's advertised roster, read from its live launch's bridge file. */
function programRoster(karstDirectory: string): readonly string[] {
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
      if (names.includes("recover_write")) return names;
    } catch {
      // Not a launch directory, or one being written.
    }
  }
  return [];
}

/**
 * One loopback provider whose Responses requests go to the current scripted plan: the provider's
 * base URL is fixed in Pi's `models.json` when the service starts, each run gets its own plan.
 */
async function switchingProvider(roster: () => readonly string[]) {
  let upstream: ScriptedPiResponsesServer | undefined;
  const front = createServer((request, response) => {
    if (upstream === undefined) {
      response.writeHead(503).end();
      return;
    }
    const target = new URL(upstream.baseUrl);
    const forward = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        method: request.method,
        path: request.url,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    forward.on("error", () => response.destroy());
    // Pi aborting its request (an aborted turn) aborts the upstream request too.
    response.on("close", () => forward.destroy());
    request.pipe(forward);
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    front.closeAllConnections();
    await new Promise<void>((resolve) => front.close(() => resolve()));
  });
  return {
    baseUrl: `http://127.0.0.1:${String((front.address() as AddressInfo).port)}/v1`,
    async use(
      plan: Omit<ScriptedPiResponsesPlan, "model" | "expectedToolNames">,
    ): Promise<ScriptedPiResponsesServer> {
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_MODEL,
        ...plan,
        // Read per request, once the run's Pi is up.
        get expectedToolNames() {
          return roster();
        },
      });
      cleanups.push(() => server.close());
      upstream = server;
      return server;
    },
  };
}

/** The application generation routes, as the `karst/programs` provider calls them. */
async function generation(
  base: string,
  client: Client,
  path: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(new URL(path, base), {
    method: "POST",
    headers: {
      origin: new URL(base).origin,
      "content-type": "application/json",
      [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
    },
    body: JSON.stringify({ revision: 1, ...body }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

/** The run settles only once the normal turn ends; intermediate saves keep it running. */
async function settledRun(lane: Lane, client: Client, programId: string, runId: string) {
  const base = lane.runtime.browserUrl;
  await expect
    .poll(
      async () => {
        const run = (
          await generation(base, client, PROGRAM_GENERATION_PATHS_V1.generation, { programId })
        ).body.run;
        return run?.runId === runId && run.status !== "running" ? "settled" : "running";
      },
      { timeout: 240_000, interval: 200 },
    )
    .toBe("settled");
  // Every run is over and its Pi child stopped (no tab selects the conversation).
  await lane.runtime.programGeneration!.idle();
  return (await generation(base, client, PROGRAM_GENERATION_PATHS_V1.generation, { programId }))
    .body;
}

it("streams fixed standard calls before dispatch, saves beyond three calls and broadcasts to every current mount through pinned Pi", async () => {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/shared.tsx": SHARED },
    { agent: { protocols: ["patch", "source-edit"] } },
  );
  const { karstDirectory } = fixture.project;
  const rosters: (readonly string[])[] = [];
  const provider = await switchingProvider(() => {
    const roster = programRoster(karstDirectory);
    rosters.push(roster);
    return roster;
  });
  const scripted = await createScriptedPiResponsesProvider({ baseUrl: provider.baseUrl });
  cleanups.push(() => rm(scripted.root, { recursive: true, force: true }));
  const children: PiChild[] = [];
  const lane = await startRuntime(fixture, {
    helmLaunch: {
      ...sourceTreeHelmLaunch(),
      responseTimeoutMs: 240_000,
      ambientEnv: { ...process.env, ...scripted.environmentOverlay },
      spawn: (command, env) => {
        const child = nodePiWorkerSpawn(command, env);
        const record: PiChild = { stdout: [] };
        child.stdout.on("data", (chunk: Buffer) => record.stdout.push(chunk));
        children.push(record);
        return child;
      },
    },
  });
  const s0 = await waitForServed(lane, 0);
  await writeFile(
    join(karstDirectory, "state", "agent-provider.json"),
    `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
    { mode: 0o600 },
  );
  const base = lane.runtime.browserUrl;
  const requester = await browserClient(base);
  const bystander = await browserClient(base);
  const path = "karst-programs/card/Main.tsx";
  const source = 'export default function Main() { return <div title="v1">Card</div>; }\n';
  const firstCall = submitCall("create", "card", source);
  const editCall = (n: number) => ({
    id: `fc_edit_${n}`,
    callId: `call_edit_${n}`,
    name: "source_edit",
    arguments: {
      files: [
        { kind: "replace", path, replacements: [{ oldText: `v${n - 1}`, newText: `v${n}` }] },
      ],
    },
  });
  // Each Patch call rewrites the stored source the previous turn saved: v(n-1) becomes vn.
  const patchSources: string[] = ["", ""];
  const patchCall = (n: 2 | 3) => ({
    id: `fc_patch_${n}`,
    callId: `call_patch_${n}`,
    name: "apply_patch",
    get arguments() {
      const stored = patchSources[n - 2]!;
      return {
        patch: `*** Begin Patch\n*** Update File: ${path}\n@@\n${stored
          .trimEnd()
          .split("\n")
          .map((line) => `-${line}`)
          .join("\n")}\n${stored
          .trimEnd()
          .replace(`v${n - 1}`, `v${n}`)
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n")}\n*** End Patch`,
      };
    },
  });
  const saved = (body: Readonly<Record<string, unknown>>) =>
    expect(body.status, JSON.stringify(body)).toBe("saved");
  let firstMount: Awaited<ReturnType<typeof opened>> | undefined;
  let secondMount: Awaited<ReturnType<typeof opened>> | undefined;
  const previewStates: { head: string | null; dispatches: number; selector: unknown }[] = [];
  const firstServer = await provider.use({
    userPrompt: "Create and refine card.",
    argumentsChunkSize: 24,
    finalAssistantText: "Saved five revisions.",
    turns: [firstCall, patchCall(2), patchCall(3), editCall(4), editCall(5)].map((call, index) => ({
      call,
      expectResult: saved,
      afterResult: async () => {
        const head = (await lane.runtime.programGeneration!.status({ programId: "card" })).head!;
        const storedSource = (await lane.runtime.programs!.open(
          "card",
        ))!.head.material.modules.find((module) => module.path === path)!.source;
        if (index < 2) patchSources[index] = storedSource;
        await eligibleAt(lane, "card", s0, head);
        firstMount = await opened(requester, "card");
        secondMount = await opened(bystander, "card");
      },
    })),
    beforeArgumentsEnd: async (call) => {
      const status = await lane.runtime.programGeneration!.status({ programId: "card" });
      previewStates.push({
        head: status.head,
        dispatches: lines(children[0]!).filter((row) => row.type === "tool_execution_start").length,
        selector: selectorOf(lane.history.accepted()!),
      });
      if (call.callId === firstCall.callId) {
        expect(status.head).toBeNull();
        await expect
          .poll(async () => (await requester.open("card")).body.kind, {
            timeout: 30_000,
            interval: 50,
          })
          .toBe("opened");
        firstMount = await opened(requester, "card");
        secondMount = await opened(bystander, "card");
        expect(firstMount.revisionId).toBe(secondMount.revisionId);
      } else {
        await expect
          .poll(
            async () => {
              const result = await lane.owner.stream({
                interpreted: { have: null },
                browserClientId: requester.clientId,
                activationId: firstMount!.activationId,
              });
              return result.ok ? result.kind : "refused";
            },
            { timeout: 30_000, interval: 50 },
          )
          .toBe("streamed");
        const a = await lane.owner.stream({
          interpreted: { have: null },
          browserClientId: requester.clientId,
          activationId: firstMount!.activationId,
        });
        const b = await lane.owner.stream({
          interpreted: { have: null },
          browserClientId: bystander.clientId,
          activationId: secondMount!.activationId,
        });
        expect(a).toMatchObject({ ok: true, kind: "streamed" });
        expect(b).toMatchObject({ ok: true, kind: "streamed" });
      }
    },
  });
  const started = await generation(base, requester, PROGRAM_GENERATION_PATHS_V1.generate, {
    prompt: "Create and refine card.",
    programId: "card",
  });
  expect(started.body.kind).toBe("started");
  const finished = await settledRun(lane, requester, "card", started.body.runId);
  firstServer.assertComplete();
  expect(firstServer.calls.map((call) => call.name)).toEqual([
    "source_edit",
    "apply_patch",
    "apply_patch",
    "source_edit",
    "source_edit",
  ]);
  expect(finished.run).toMatchObject({
    status: "settled",
    submissions: 5,
    expectedHead: null,
    settledRevisionId: finished.head,
  });
  expect(previewStates).toHaveLength(5);
  expect(previewStates.map((row) => row.dispatches)).toEqual([0, 1, 2, 3, 4]);
  expect(previewStates.every((row) => JSON.stringify(row.selector) === JSON.stringify(s0))).toBe(
    true,
  );
  // The program grant: the standard roster minus the program policy's exclusions.
  expect(rosters.at(-1)).toEqual(
    expect.arrayContaining(["apply_patch", "await_program", "source_edit"]),
  );
  expect(
    rosters.at(-1)!.filter((name) => conversationPolicyV1("program").excludedTools.has(name)),
  ).toEqual([]);
  expect(await readFile(join(fixture.project.root, "src/app.tsx"), "utf8")).toBe(APP);
  expect((await lane.runtime.programs!.history("card"))?.length).toBe(5);
  const h5 = finished.head;
  await eligibleAt(lane, "card", s0, h5);
  const currentA = await opened(requester, "card");
  const currentB = await opened(bystander, "card");
  // A later run adding a server function is not repeated here: preview delivery withholds new
  // server authority (program-activations "withholds new server authority ..."), and a
  // Pi-saved program's server function is called in program-surfaces-browser.
  expect(currentA.revisionId).toBe(h5);
  expect(currentB.revisionId).toBe(h5);
}, 600_000);

it("prepares terminal development source through pinned Pi message updates before the standard call saves", async () => {
  const app =
    '"use interpreter";\nexport default function App() { return <main title="saved">Application</main>; }\n';
  const fixture = await lifecycleFixture(
    { "src/app.tsx": app },
    { agent: { protocols: ["source-edit"] } },
  );
  const provider = await switchingProvider(() => programRoster(fixture.project.karstDirectory));
  const scripted = await createScriptedPiResponsesProvider({ baseUrl: provider.baseUrl });
  cleanups.push(() => rm(scripted.root, { recursive: true, force: true }));
  const children: PiChild[] = [];
  const lane = await startRuntime(fixture);
  const s0 = await waitForServed(lane, 0);
  const before = lane.session.acceptedSnapshot();
  await writeFile(
    join(fixture.project.karstDirectory, "state", "agent-provider.json"),
    `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
    { mode: 0o600 },
  );
  const base = lane.runtime.browserUrl;
  const observer = async () => {
    const origin = new URL(base).origin;
    const carrier = ((path: string | URL | Request, init?: RequestInit) =>
      fetch(new URL(path instanceof Request ? path.url : path, origin), {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), origin },
      })) as typeof fetch;
    const page = await carrier("/");
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())![1]!),
    );
    const browser = createProjectBrowserTransport({ bootstrap, fetch: carrier });
    const snapshot = await browser.requestSnapshot();
    await browser.postClientState(
      {
        revision: 1,
        kind: "installed",
        cursor: snapshot.cursor,
        projectId: snapshot.release.projectId,
        versionId: snapshot.release.versionId,
      },
      snapshot.release,
    );
    return {
      browser,
      clientId: bootstrap.browserClientId,
      snapshot,
      async preview() {
        const response = await carrier(PREVIEW_PATH_V1, {
          headers: {
            [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
            [INTERPRETED_HAVE_HEADER_V1]: "none",
            ...releaseHeaders(snapshot.release),
          },
        });
        expect(response.status).toBe(200);
        return ownPreviewResponseV1(await response.json());
      },
    };
  };
  const a = await observer();
  const b = await observer();
  let streamed = false;
  const server = await provider.use({
    userPrompt: "Refine the application client.",
    argumentsChunkSize: 24,
    finalAssistantText: "Saved the application client.",
    turns: [
      {
        call: {
          id: "fc_application",
          callId: "call_application",
          name: "source_edit",
          arguments: {
            target: { kind: "project" },
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [{ oldText: "saved", newText: "streamed" }],
              },
            ],
          },
        },
        expectResult: (result) => expect(result.status, JSON.stringify(result)).toBe("saved"),
      },
    ],
    beforeArgumentsEnd: async () => {
      await expect
        .poll(async () => (await a.preview()).kind, { timeout: 60_000, interval: 50 })
        .toBe("preview");
      const firstAnswer = await a.preview();
      const secondAnswer = await b.preview();
      if (firstAnswer.kind !== "preview" || secondAnswer.kind !== "preview")
        throw new Error("previews were not delivered");
      const first = decodeNfSuccessorV1(firstAnswer.successor, { verify: "stored" });
      const second = decodeNfSuccessorV1(secondAnswer.successor, { verify: "stored" });
      expect(first.binding).toMatchObject({
        kind: "preview",
        release: a.snapshot.release,
      });
      expect(second.binding).toMatchObject({
        kind: "preview",
        release: b.snapshot.release,
      });
      if (first.binding.kind !== "preview" || second.binding.kind !== "preview")
        throw new Error("preview binding");
      expect(first.binding.epoch).toBe(second.binding.epoch);
      expect(first.binding.callId).toMatch(/^ati1_b3:/);
      expect(JSON.stringify(first.units.map((unit) => unit.node))).toContain("streamed");
      expect(lane.session.acceptedSnapshot()).toEqual(before);
      expect(await readFile(join(fixture.project.root, "src/app.tsx"), "utf8")).toBe(app);
      expect(lines(children[0]!).filter((row) => row.type === "tool_execution_start")).toHaveLength(
        0,
      );
      expect(selectorOf(lane.history.accepted()!)).toEqual(s0);
      streamed = true;
    },
  });
  const errors: string[] = [];
  const exit = await runAgentCli(
    [
      "--harness",
      "pi",
      "--model",
      SCRIPTED_PI_RESPONSES_MODEL_REF,
      "Refine the application client.",
    ],
    {
      ...nodeAgentCommandDependencies(),
      ...sourceTreeHelmLaunch(),
      agentMcpProxyLaunch: sourceTreeAgentMcpProxyLaunch,
      cwd: fixture.project.root,
      ambientEnv: { ...process.env, ...scripted.environmentOverlay },
      io: { out() {}, error: (message) => errors.push(message) },
      launchProvider(command) {
        // Production terminal argv/grant/session ownership; native JSON presentation in this
        // piped terminal exercises Pi's non-RPC extension session callbacks.
        const child = spawn(scripted.pi.command, [...command.argv, "--mode", "json"], {
          cwd: command.cwd,
          env: { ...process.env, ...scripted.environmentOverlay, ...command.environmentOverlay },
          stdio: ["pipe", "pipe", "pipe"],
        });
        const record: PiChild = { stdout: [] };
        child.stdout.on("data", (chunk: Buffer) => record.stdout.push(chunk));
        children.push(record);
        child.stdin.end();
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
    },
  );
  expect(exit, errors.join("\n")).toBe(0);
  server.assertComplete();
  expect(streamed).toBe(true);
  await waitForServed(lane, 1);
  expect(await readFile(join(fixture.project.root, "src/app.tsx"), "utf8")).toContain("streamed");
  const latest = await observer();
  expect(await latest.preview()).toEqual({ revision: 1, kind: "saved" });
}, 600_000);
