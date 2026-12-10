import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH, randomToken } from "@karst/crypto";
import {
  PROJECT_FOUNDATION_STATUS,
  encodeProjectControlAttachmentReply,
  encodeProjectControlReply,
  detachProjectControlReply,
  locateProjectRoot,
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  projectRootErrorProjectControlReply,
  providerSessionProjectControlReply,
  startControlServer,
  karstConfigurationErrorProjectControlReply,
  validateProjectRoot,
  type ProjectAgentAttachmentGrant,
} from "@karst/project-service";
import {
  nodeAgentProviderPreferencesStore,
  ProviderCommandError,
  type ProviderCommand,
} from "@karst/project-service/agent-provider";
import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import { readStarter, starterOpeningText, startersDirectory } from "@karst/catalog/starters";
import { CONVERSATION_INDEX_SCHEMA } from "../../project-service/src/conversation-store.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture";
import { FINAL_PATCH_AGENT_TOOL_SPECS } from "./final-agent-tool-fixture.js";

import {
  AGENT_USAGE,
  runAgentCli,
  type AgentCommandDependencies,
  type RunningProvider,
} from "../src/project/agent-command.js";
import { recordAgentSessionKey } from "../src/project/agent-mcp-proxy.js";
import {
  attachAgentControl,
  detachAgentControl,
  providerSessionControl,
} from "../src/project/control-client.js";
import { nodeDuplexChannel } from "@karst/os/node";

const projectAuthoringToolSpecsV1 = () => FINAL_PATCH_AGENT_TOOL_SPECS;

const CLAUDE_HELP = [
  '--tools <tools...>  Use "" to disable all',
  "--strict-mcp-config",
  "--mcp-config <configs...>",
  "--allowedTools <tools...>",
  "--system-prompt[-file]",
  "--model <model>",
  "--effort <level>",
  "--continue",
  "--resume",
  "--settings <file-or-json>",
].join("\n");

/** Claude's probe on a machine where Claude is, or is not, on PATH. */
function claudeOnPath(installed: boolean): Pick<AgentCommandDependencies, "probeClaudeHelp"> {
  return {
    async probeClaudeHelp() {
      if (!installed) {
        throw new ProviderCommandError("client-missing", "claude is not installed or not on PATH");
      }
      return CLAUDE_HELP;
    },
  };
}

const roots: string[] = [];
const running: RunningNodeProjectService[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((service) => service.close().catch(() => undefined)));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-cli-"));
  roots.push(root);
  return root;
}

async function project(): Promise<string> {
  const root = await tempRoot();
  await writeFile(
    join(root, "karst.config.json"),
    // The empty starter's file pages, which a history-sourced first start opens.
    '{"data":{"database":{"kind":"pglite"}},"routing":{"directory":"src/routes","pages":"files"},"agent":{"protocols":["patch"]}}\n',
  );
  return root;
}

async function start(root: string): Promise<RunningNodeProjectService> {
  // History-sourced (no `nativeFilesystem` key): a first start opens the empty starter.
  // A restart finds the history and needs no opening file.
  const opening = join(root, ".karst/opening.json");
  if (!existsSync(join(root, ".karst/state"))) {
    await mkdir(join(root, ".karst"), { recursive: true });
    await writeFile(opening, starterOpeningText(readStarter("empty", startersDirectory())));
  }
  const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  const service = await startNodeProjectService(
    found,
    { browserPort: await reserveLoopbackPort() },
    {
      projectDependencies: installed,
      installedRuntimePackageRoot:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
      serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
      pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      localProcessReadinessTimeoutMs:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
    },
  );
  running.push(service);
  return service;
}

/**
 * A foreign project's live control socket. Only whether the refused command reached it matters,
 * so the real control server answers with foundation status and counts attach requests.
 */
async function foreignControl(
  root: string,
): Promise<{ readonly attaches: number; close(): Promise<void> }> {
  const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const counted = { attaches: 0 };
  const server = await startControlServer(
    found,
    {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "aaaaaaaa",
    },
    {
      status: () => PROJECT_FOUNDATION_STATUS,
      async attachAgent() {
        counted.attaches += 1;
        throw new Error("a foreign project's service must not be attached");
      },
      rollbackAgent() {},
    },
  );
  return {
    get attaches() {
      return counted.attaches;
    },
    close: () => server.close(),
  };
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function failDetachTransport(): AgentCommandDependencies["controlChannel"] {
  let connections = 0;
  return {
    ...nodeDuplexChannel,
    async connect(path, options) {
      connections += 1;
      if (connections === 1) return nodeDuplexChannel.connect(path, options);
      await Promise.resolve();
      throw Object.assign(new Error("injected detach connection failure"), {
        code: "ECONNRESET",
      });
    },
  };
}

function agentDependencies(
  root: string,
  output: string[],
  errors: string[],
  overrides: Partial<AgentCommandDependencies> = {},
): AgentCommandDependencies {
  return {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait: new Promise(() => undefined), cancel: () => undefined }),
    startProjectService: async () => {
      throw new Error("karst agent must not start the project service");
    },
    io: {
      out: (message) => output.push(message),
      error: (message) => errors.push(message),
    },
    files: {
      async ensureDirectory() {},
      async replaceFile() {},
      async removeDirectory() {},
    },
    ambientEnv: {},
    preferences: {
      async read() {
        return null;
      },
      async replace() {},
    },
    async piDefaults() {
      return { model: "openai/gpt-6.1-terra", reasoning: "medium" };
    },
    async probeClaudeHelp() {
      throw new Error("only a Claude launch probes its client");
    },
    launchProvider(): RunningProvider {
      return {
        wait: Promise.resolve({ code: 0, signal: null }),
        kill() {},
      };
    },
    ...overrides,
  };
}

describe("karst agent", { timeout: 30_000 }, () => {
  it("refuses when the project service is absent with one pnpm start repair", async () => {
    const root = await project();
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runAgentCli([], agentDependencies(root, output, errors))).toBe(1);
    expect(output).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_SERVICE_NOT_RUNNING:.*run pnpm start/u);
    expect(errors.at(-1)).toContain("repair=run-pnpm-start");
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports missing configuration rather than absent service when stopped", async () => {
    const root = await tempRoot();
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runAgentCli([], agentDependencies(root, output, errors))).toBe(1);
    expect(output).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_ROOT_MISSING:/u);
    expect(errors.at(-1)).toContain("karst.config.json");
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports invalid configuration rather than absent service when stopped", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "karst.config.json"), "{", "utf8");
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runAgentCli([], agentDependencies(root, output, errors))).toBe(1);
    expect(output).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_CONFIGURATION_INVALID:.*malformed-json/u);
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a live attachment when saved configuration is invalid and does not create provider files", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeProjectControlReply(karstConfigurationErrorProjectControlReply("malformed-json")),
    );
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(output).toEqual([]);
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_CONFIGURATION_INVALID:.*malformed-json/u);
  });

  it("refuses a live attachment when the saved marker is missing", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeProjectControlReply(projectRootErrorProjectControlReply()),
    );
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(output).toEqual([]);
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_ROOT_MISSING:/u);
  });

  it("refuses a .karst symlink into a foreign live service before connecting", async () => {
    const foreign = await project();
    const foreignService = await foreignControl(foreign);
    try {
      const local = await project();
      await symlink(join(foreign, ".karst"), join(local, ".karst"), "dir");
      const connections: string[] = [];
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runAgentCli(
          [],
          agentDependencies(local, output, errors, {
            controlChannel: {
              ...nodeDuplexChannel,
              connect(path, options) {
                connections.push(path);
                return nodeDuplexChannel.connect(path, options);
              },
            },
          }),
        ),
      ).toBe(1);
      expect(connections).toEqual([]);
      expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*directory-unavailable/u);
      expect(foreignService.attaches).toBe(0);
    } finally {
      await foreignService.close();
    }
  });

  it("refuses a control.sock symlink into a foreign live service before connecting", async () => {
    const foreign = await project();
    const foreignService = await foreignControl(foreign);
    try {
      const local = await project();
      await mkdir(join(local, ".karst/sockets"), { recursive: true });
      await symlink(
        join(foreign, ".karst/sockets/control.sock"),
        join(local, ".karst/sockets/control.sock"),
      );
      const connections: string[] = [];
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runAgentCli(
          [],
          agentDependencies(local, output, errors, {
            controlChannel: {
              ...nodeDuplexChannel,
              connect(path, options) {
                connections.push(path);
                return nodeDuplexChannel.connect(path, options);
              },
            },
          }),
        ),
      ).toBe(1);
      expect(connections).toEqual([]);
      expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*occupied-path/u);
      expect(foreignService.attaches).toBe(0);
    } finally {
      await foreignService.close();
    }
  });

  it("does not recreate .karst during provider materialization after attach", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    let karstLstats = 0;
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            projectFs: {
              ...nodeProjectRootFileSystem,
              async lstat(path: string) {
                if (path === join(root, ".karst")) {
                  karstLstats += 1;
                  if (karstLstats > 1) {
                    const error = new Error("missing") as NodeJS.ErrnoException;
                    error.code = "ENOENT";
                    throw error;
                  }
                }
                return nodeProjectRootFileSystem.lstat(path);
              },
            },
            files: {
              async ensureDirectory(path: string, mode: number) {
                created.push(path);
                await mkdir(path, { recursive: true, mode });
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_SERVICE_NOT_RUNNING:/u);
    expect((await lstat(join(root, ".karst"))).isDirectory()).toBe(true);
    expect(control.methods).toContain("detach-agent");
  });

  it("creates only the agent leaf and one launch directory under a service-owned real tmp directory", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    const tmp = join(root, ".karst/tmp");
    const tmpBefore = await lstat(tmp);
    expect(tmpBefore.isDirectory()).toBe(true);
    expect(tmpBefore.mode & 0o777).toBe(0o700);
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(0);
    } finally {
      await control.close();
    }
    const agent = join(root, ".karst/tmp/agent");
    expect(created[0]).toBe(agent);
    expect(created.slice(1).every((path) => path === agent || dirname(path) === agent)).toBe(true);
    expect(new Set(created.filter((path) => path !== agent)).size).toBe(1);
    expect(created.includes(join(root, ".karst"))).toBe(false);
    expect(created.includes(tmp)).toBe(false);
    expect(errors).toEqual([]);
  });

  it("refuses a non-directory .karst/tmp without creating tmp or .karst", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded, { tmp: false });
    const tmp = join(root, ".karst/tmp");
    await writeFile(tmp, "not-a-directory");
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*directory-unavailable/u);
    expect((await lstat(tmp)).isFile()).toBe(true);
    expect(control.methods).toContain("detach-agent");
  });

  it("does not attach to a foreign project's running service", async () => {
    const foreign = await project();
    const foreignService = await foreignControl(foreign);
    try {
      const local = await project();
      const output: string[] = [];
      const errors: string[] = [];
      expect(await runAgentCli([], agentDependencies(local, output, errors))).toBe(1);
      expect(errors.at(-1)).toMatch(/^KST_PROJECT_SERVICE_NOT_RUNNING:/u);
      expect(foreignService.attaches).toBe(0);
    } finally {
      await foreignService.close();
    }
  });

  /**
   * These journeys share one live service. Each leaves the attachment released except the failed
   * detach, which leaves it held and therefore runs last. The lost-service journey closes the
   * service and leaves a restarted one for the failed detach.
   */
  describe("against one live service", () => {
    let root: string;
    let service: RunningNodeProjectService;

    const store = () => join(root, ".karst", "state", "conversations");
    /** A Pi session file in the project store whose one user message is at `timestamp`. */
    const storedSession = async (id: string, timestamp: string, text: string) => {
      await mkdir(store(), { recursive: true });
      await writeFile(
        join(store(), `${id}.jsonl`),
        [
          { type: "session", version: 3, id, cwd: root, timestamp },
          {
            type: "message",
            id: "m1",
            parentId: null,
            timestamp,
            message: {
              role: "user",
              content: [{ type: "text", text }],
              timestamp: Date.parse(timestamp),
            },
          },
        ]
          .map((row) => JSON.stringify(row))
          .join("\n") + "\n",
      );
    };

    beforeAll(async () => {
      root = await project();
      // Conversations the service indexed in an earlier run: a program's, an
      // application's and a service-created Helm chat's rows are on disk before this
      // service opens the index.
      await mkdir(store(), { recursive: true });
      await writeFile(
        join(root, ".karst", "opening.json"),
        starterOpeningText(readStarter("empty", startersDirectory())),
      );
      await writeFile(
        join(store(), "index.json"),
        JSON.stringify({
          schema: CONVERSATION_INDEX_SCHEMA,
          rows: [
            {
              id: "program-1",
              owner: "program",
              createdAt: "2026-09-20T00:00:00.000Z",
            },
            {
              id: "app-1",
              owner: "application",
              createdAt: "2026-09-20T00:00:00.000Z",
            },
            {
              id: "dev-latest",
              owner: "helm",
              instructionSet: [],
              createdAt: "2026-09-20T00:00:00.000Z",
            },
          ],
        }),
      );
      service = await start(root);
      // The module afterEach releases tracked roots and services after every case; this pair
      // lives for the whole block instead.
      roots.splice(roots.indexOf(root), 1);
      running.splice(running.indexOf(service), 1);
    }, 60_000);

    afterAll(async () => {
      await service?.close().catch(() => undefined);
      if (root !== undefined) await rm(root, { recursive: true, force: true });
    });

    it("refuses a second launch while the first Pi transition is held", async () => {
      const hold = deferred<{ code: number | null; signal: NodeJS.Signals | null }>();
      const firstOut: string[] = [];
      const firstErr: string[] = [];
      const first = runAgentCli(
        [],
        agentDependencies(root, firstOut, firstErr, {
          launchProvider: () => ({
            wait: hold.promise,
            kill() {
              hold.resolve({ code: 0, signal: "SIGTERM" });
            },
          }),
        }),
      );
      await viWait(() => firstOut.some((line) => line.startsWith("agent: attached")));
      const secondOut: string[] = [];
      const secondErr: string[] = [];
      expect(await runAgentCli([], agentDependencies(root, secondOut, secondErr))).toBe(1);
      expect(secondErr.at(-1)).toMatch(/^KST_PROVIDER_SESSION_IN_USE:.*transition-in-use/u);
      hold.resolve({ code: 0, signal: null });
      expect(await first).toBe(0);
      expect((await service.status()).agent.kind).toBe("none");
    });

    it("releases only the attachment on graceful client exit", async () => {
      const before = await service.status();
      const shutdown = deferred<void>();
      const hold = deferred<{ code: number | null; signal: NodeJS.Signals | null }>();
      const output: string[] = [];
      const errors: string[] = [];
      const runningAgent = runAgentCli(
        [],
        agentDependencies(root, output, errors, {
          waitForShutdown: () => ({
            wait: shutdown.promise,
            cancel() {},
          }),
          launchProvider: () => ({
            wait: hold.promise,
            kill() {
              hold.resolve({ code: 0, signal: "SIGTERM" });
            },
          }),
        }),
      );
      await viWait(() => output.some((line) => line.startsWith("agent: attached")));
      expect((await service.status()).agent.kind).toBe("attached");
      shutdown.resolve();
      expect(await runningAgent).toBe(0);
      const after = await service.status();
      expect(after.agent).toEqual({ kind: "none" });
      expect(after.session).toEqual(before.session);
      expectSameApplicationRecords(after.application, before.application);
      expect(after.promotion).toEqual(before.promotion);
      expect(errors).toEqual([]);
    });

    it("leaves accepted, active, and served records unchanged after a provider crash", async () => {
      const before = await service.status();
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            launchProvider: () => ({
              wait: Promise.resolve({ code: 1, signal: null }),
              kill() {},
            }),
          }),
        ),
      ).toBe(1);
      const after = await service.status();
      expect(after.session).toEqual(before.session);
      expectSameApplicationRecords(after.application, before.application);
      expect(after.promotion).toEqual(before.promotion);
      expect(after.agent).toEqual({ kind: "none" });
    });

    it("a terminal attaches only to Helm-owned conversations: selection skips and a claim refuses application and program ones, and any grant authoring did not authorize", async () => {
      await storedSession("dev-older", "2026-09-21T10:00:00.000Z", "older work");
      await storedSession("dev-latest", "2026-09-22T10:00:00.000Z", "latest work");
      await storedSession("program-1", "2026-09-23T10:00:00.000Z", "program chat");
      await storedSession("app-1", "2026-09-23T11:00:00.000Z", "application chat");
      let launched: ProviderCommand | undefined;
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runAgentCli(
          ["--harness", "pi", "--continue"],
          agentDependencies(root, output, errors, {
            launchProvider(command) {
              launched = command;
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(0);
      expect(errors).toEqual([]);
      expect(launched!.argv.slice(-4)).toEqual([
        "--session",
        expect.stringMatching(/dev-latest/u),
        "--session-dir",
        store(),
      ]);

      const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
      const { attachment } = await attachAgentControl(located, nodeDuplexChannel);
      const grant = { attachmentId: attachment.attachmentId, credential: attachment.credential };
      try {
        // A terminal claims only Helm-owned conversations: application and program ones refuse.
        for (const sessionId of ["program-1", "app-1"]) {
          await expect(
            providerSessionControl(located, nodeDuplexChannel, {
              action: "claim",
              ...grant,
              provider: "pi",
              sessionId,
            }),
          ).rejects.toMatchObject({
            code: "KST_PROVIDER_SESSION_UNSELECTABLE",
            repair: { params: { provider: "pi", reason: "not-development-conversation" } },
          });
        }
        // A claim for a grant authoring did not authorize refuses before serving's claims see it:
        // an unknown attachment or a wrong credential leaves the session free for the held grant.
        for (const [forged, reason] of [
          [{ ...grant, attachmentId: `paa1_${"f".repeat(32)}` }, "unknown-attachment"],
          [{ ...grant, credential: "forged-credential" }, "invalid-credential"],
        ] as const) {
          await expect(
            providerSessionControl(located, nodeDuplexChannel, {
              action: "claim",
              ...forged,
              provider: "pi",
              sessionId: "dev-older",
            }),
          ).rejects.toMatchObject({
            code: "KST_AGENT_ATTACHMENT_REFUSED",
            repair: { params: { reason } },
          });
        }
        expect(
          await providerSessionControl(located, nodeDuplexChannel, {
            action: "status",
            ...grant,
            provider: "pi",
            sessionId: "dev-older",
          }),
        ).toEqual({ kind: "provider-session", inUse: false });

        // A detach under a forged credential refuses before serving releases anything. The claim
        // is releasable (its provider child has exited), yet it stays: another attachment's claim
        // of the session is refused, and the grant's own detach then releases it.
        await providerSessionControl(located, nodeDuplexChannel, {
          action: "claim",
          ...grant,
          provider: "pi",
          sessionId: "dev-older",
        });
        const provider = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]);
        try {
          await providerSessionControl(located, nodeDuplexChannel, {
            action: "bind-child",
            ...grant,
            provider: "pi",
            sessionId: "dev-older",
            childPid: provider.pid!,
          });
        } finally {
          const exited = once(provider, "exit");
          provider.kill();
          await exited;
        }
        await expect(
          detachAgentControl(located, nodeDuplexChannel, {
            ...grant,
            credential: "forged-credential",
          }),
        ).rejects.toMatchObject({
          code: "KST_AGENT_ATTACHMENT_REFUSED",
          repair: { params: { reason: "invalid-credential" } },
        });
        const other = (await attachAgentControl(located, nodeDuplexChannel)).attachment;
        const otherGrant = { attachmentId: other.attachmentId, credential: other.credential };
        try {
          await expect(
            providerSessionControl(located, nodeDuplexChannel, {
              action: "claim",
              ...otherGrant,
              provider: "pi",
              sessionId: "dev-older",
            }),
          ).rejects.toMatchObject({
            code: "KST_PROVIDER_SESSION_IN_USE",
            repair: { params: { reason: "session-in-use" } },
          });
        } finally {
          await detachAgentControl(located, nodeDuplexChannel, otherGrant);
        }
      } finally {
        await detachAgentControl(located, nodeDuplexChannel, grant);
      }
    });

    it("keeps a Claude SessionStart and Pi terminal claim separate through detach", async () => {
      const id = "11111111-1111-4111-8111-111111111111";
      await storedSession(id, "2026-09-27T10:00:00.000Z", "Pi fixture");

      const piHold = deferred<{ code: number | null; signal: NodeJS.Signals | null }>();
      const piOut: string[] = [];
      const piErr: string[] = [];
      const pi = runAgentCli(
        ["--harness", "pi", "--continue"],
        agentDependencies(root, piOut, piErr, {
          launchProvider: () => ({
            wait: piHold.promise,
            kill() {
              piHold.resolve({ code: 0, signal: "SIGTERM" });
            },
          }),
        }),
      );
      await viWait(() => piOut.some((line) => line.startsWith("agent: attached")));

      const claudeHold = deferred<{ code: number | null; signal: NodeJS.Signals | null }>();
      const claudeOut: string[] = [];
      const claudeErr: string[] = [];
      let claudeCommand: ProviderCommand | undefined;
      const claude = runAgentCli(
        ["--harness", "claude"],
        agentDependencies(root, claudeOut, claudeErr, {
          ...claudeOnPath(true),
          files: realFiles(),
          launchProvider(command) {
            claudeCommand = command;
            return {
              wait: claudeHold.promise,
              kill() {
                claudeHold.resolve({ code: 0, signal: "SIGTERM" });
              },
            };
          },
        }),
      );
      await viWait(() => claudeCommand !== undefined);
      const command = claudeCommand!;
      // The service runs the default `agent.network: "full"`, which the grant carries to the launch.
      expect(command.argv.slice(0, 2)).toEqual(["--tools", "WebFetch,WebSearch"]);
      const configPath = command.argv[command.argv.indexOf("--mcp-config") + 1]!;
      const keyPath = join(dirname(configPath), "claude-session-key");
      const attachmentId = claudeOut
        .find((line) => line.startsWith("agent: attached"))!
        .slice("agent: attached ".length);
      await recordAgentSessionKey({
        keyPath,
        stdin: Readable.from([
          JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: id }),
        ]),
        providerClaim: {
          clientConfigPath: join(dirname(configPath), "mcp-client.json"),
          attachmentId,
          controlSocketPath: join(root, ".karst", "sockets", "control.sock"),
        },
      });
      expect(await readFile(keyPath, "utf8")).toBe(id);
      expect((await service.status()).agent).toMatchObject({ kind: "attached", count: 2 });
      claudeHold.resolve({ code: 0, signal: null });
      expect(await claude).toBe(0);
      expect((await service.status()).agent).toMatchObject({ kind: "attached", count: 1 });
      piHold.resolve({ code: 0, signal: null });
      expect(await pi).toBe(0);
      expect((await service.status()).agent).toEqual({ kind: "none" });
      expect([...piErr, ...claudeErr]).toEqual([]);
    });

    it(
      "fails closed when the service is lost and does not invent a private topology",
      { timeout: 65_000 },
      async () => {
        const before = await service.status();
        const hold = deferred<{ code: number | null; signal: NodeJS.Signals | null }>();
        const output: string[] = [];
        const errors: string[] = [];
        let providerLaunched = false;
        const runningAgent = runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            launchProvider: () => {
              providerLaunched = true;
              return {
                wait: hold.promise,
                kill() {
                  hold.resolve({ code: 1, signal: "SIGTERM" });
                },
              };
            },
          }),
        );
        await viWait(() => providerLaunched);
        await service.close();
        expect(await runningAgent).toBe(1);
        expect(errors.at(-1)).toMatch(
          /^(?:KST_CONTROL_CONNECTION_FAILED:.*write-failed|KST_CONTROL_PROTOCOL_INVALID:.*empty-frame|KST_PROJECT_SERVICE_NOT_RUNNING:)/u,
        );
        // The restarted service serves the block's remaining case.
        service = await start(root);
        running.splice(running.indexOf(service), 1);
        const after = await service.status();
        expect(after.session).toEqual(before.session);
        expect(after.agent).toEqual({ kind: "none" });
      },
    );

    it("fails closed when detach transport fails and leaves the exclusive attachment live", async () => {
      const before = await service.status();
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            controlChannel: failDetachTransport(),
          }),
        ),
      ).toBe(1);
      expect(errors.at(-1)).toMatch(/^KST_CONTROL_CONNECTION_FAILED:/u);
      expect(errors.at(-1)).toContain("injected detach connection failure");
      const after = await service.status();
      expect(after.agent.kind).toBe("attached");
      expect(after.session).toEqual(before.session);
      expectSameApplicationRecords(after.application, before.application);
      expect(after.promotion).toEqual(before.promotion);
    });
  });

  it("maps usage to exit 2 without starting a provider", async () => {
    const root = await project();
    const output: string[] = [];
    const errors: string[] = [];
    let launched = 0;
    expect(
      await runAgentCli(
        ["--harness"],
        agentDependencies(root, output, errors, {
          launchProvider() {
            launched += 1;
            return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
          },
        }),
      ),
    ).toBe(2);
    expect(errors).toEqual([AGENT_USAGE]);
    expect(launched).toBe(0);
  });

  it("refuses conflicting session selectors and thinking aliases", async () => {
    const root = await project();
    for (const args of [
      ["--continue", "--resume"],
      ["--thinking", "low", "--reasoning", "high"],
      ["--resume", "Build a todo app"],
      ["   "],
    ]) {
      const errors: string[] = [];
      expect(await runAgentCli(args, agentDependencies(root, [], errors))).toBe(2);
      expect(errors).toEqual([AGENT_USAGE]);
    }
  });

  it("is a client of the running service and never watches the project tree", async () => {
    const source = await readFile(
      new URL("../src/project/agent-command.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /startNodeProjectService|ProjectService\.start|createProjectService|author-host|chokidar/u,
    );
  });
});

async function viWait(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting for agent attachment");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Transient lifecycle state may converge; an identity-bearing active record must not change. */
function expectSameApplicationRecords(
  after: Awaited<ReturnType<RunningNodeProjectService["status"]>>["application"],
  before: Awaited<ReturnType<RunningNodeProjectService["status"]>>["application"],
): void {
  const activeRecord = (value: typeof after) => {
    if (value.kind !== "active") return null;
    const { lifecycleGeneration: _lifecycleGeneration, ...record } = value;
    return record;
  };
  expect(activeRecord(after)).toEqual(activeRecord(before));
}

describe("agent provider process recording", { timeout: 30_000 }, () => {
  it("launches the provider with the project root as cwd", async () => {
    const root = await project();
    const grant = fakeGrant("EXACT ATTACHED PROMPT BYTES");
    expect(grant.snapshot.head.projectId).toBe(grant.acceptedHead.projectId);
    const control = await listenFakeControl(root, encodeAttachment(grant));
    const seen: ProviderCommand[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            launchProvider(command) {
              seen.push(command);
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(0);
    } finally {
      await control.close();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.cwd).toBe(root);
    expect(seen[0]!.argv.join(" ")).toContain("apply_patch");
    expect(output).toContain("snapshot: sessionId=session-1 epoch=wal-1 seq=1");
    expect(
      output.some((line) => line.startsWith("startup: protocols=patch instructionSet=default")),
    ).toBe(true);
    expect(errors).toEqual([]);
  });

  it("does not reconstruct a prompt or independent tool roster", async () => {
    const source = await readFile(
      new URL("../src/project/agent-command.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /buildAgentSystemPrompt|projectAuthoringToolSpecsV1|LIVE_TOOL_NAMES/u,
    );
  });

  it("passes an initial prompt as the provider's final argument without remembering it", async () => {
    const root = await project();
    await mkdir(join(root, ".karst/state"), { recursive: true, mode: 0o700 });
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const seen: ProviderCommand[] = [];
    const dependencies = () =>
      agentDependencies(root, [], [], {
        preferences: nodeAgentProviderPreferencesStore(),
        launchProvider(command) {
          seen.push(command);
          return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
        },
      });
    try {
      expect(await runAgentCli(["Build", "a", "todo", "app"], dependencies())).toBe(0);
      expect(await runAgentCli([], dependencies())).toBe(0);
    } finally {
      await control.close();
    }
    expect(seen).toHaveLength(2);
    expect(seen[0]!.argv.at(-1)).toBe("Build a todo app");
    expect(seen[1]!.argv).not.toContain("Build a todo app");
  });

  it("persists explicit provider settings for later provider launches", async () => {
    const root = await project();
    await mkdir(join(root, ".karst/state"), { recursive: true, mode: 0o700 });
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const preferences = nodeAgentProviderPreferencesStore();
    const seen: ProviderCommand[] = [];
    // An explicit or saved model reads no Pi defaults.
    let defaultReads = 0;
    const dependencies = () =>
      agentDependencies(root, [], [], {
        preferences,
        async piDefaults() {
          defaultReads += 1;
          return undefined;
        },
        launchProvider(command) {
          seen.push(command);
          return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
        },
      });
    try {
      expect(
        await runAgentCli(
          ["--model", "openai-codex/gpt-5.6-luna", "--thinking", "high"],
          dependencies(),
        ),
      ).toBe(0);
      expect(await runAgentCli([], dependencies())).toBe(0);
    } finally {
      await control.close();
    }
    expect(seen).toHaveLength(2);
    expect(defaultReads).toBe(0);
    for (const command of seen) {
      expect(command.argv).toEqual(
        expect.arrayContaining(["--model", "openai-codex/gpt-5.6-luna", "--thinking", "high"]),
      );
    }
    expect(seen[0]!.argv).not.toContain("--resume");
    expect(seen[1]!.argv).not.toContain("--resume");
    expect(
      JSON.parse(await readFile(join(root, ".karst/state/agent-provider.json"), "utf8")),
    ).toEqual({
      format: 1,
      harness: "pi",
      model: "openai-codex/gpt-5.6-luna",
      reasoning: "high",
    });
  });

  it("launches the observed Pi default and saves no model, so a newer default applies next time", async () => {
    const root = await project();
    await mkdir(join(root, ".karst/state"), { recursive: true, mode: 0o700 });
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const preferences = nodeAgentProviderPreferencesStore();
    const seen: ProviderCommand[] = [];
    const defaults = ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-6"];
    let observed = 0;
    const dependencies = (args: { fails?: boolean } = {}) =>
      agentDependencies(root, [], [], {
        preferences,
        async piDefaults() {
          observed += 1;
          if (args.fails) throw new Error("Pi configuration unreadable");
          return { model: defaults[observed - 1]!, reasoning: "medium" };
        },
        launchProvider(command) {
          seen.push(command);
          return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
        },
      });
    try {
      expect(await runAgentCli(["--thinking", "high"], dependencies())).toBe(0);
      expect(await runAgentCli([], dependencies())).toBe(0);
      // Pi's configuration unreadable: Pi starts on the fixed default and reports the problem.
      expect(await runAgentCli([], dependencies({ fails: true }))).toBe(0);
    } finally {
      await control.close();
    }
    expect(observed).toBe(3);
    expect(seen[0]!.argv).toEqual(
      expect.arrayContaining(["--model", "anthropic/claude-sonnet-5-5", "--thinking", "high"]),
    );
    // The saved thinking level carries over; the model is observed again.
    expect(seen[1]!.argv).toEqual(
      expect.arrayContaining(["--model", "anthropic/claude-sonnet-5-6", "--thinking", "high"]),
    );
    expect(seen[2]!.argv).toEqual(
      expect.arrayContaining(["--model", "openai-codex/gpt-6.1-terra", "--thinking", "high"]),
    );
    expect(
      JSON.parse(await readFile(join(root, ".karst/state/agent-provider.json"), "utf8")),
    ).toEqual({ format: 1, harness: "pi", reasoning: "high" });
  });

  it("refuses malformed remembered provider settings before provider launch", async () => {
    const root = await project();
    await mkdir(join(root, ".karst/state"), { recursive: true, mode: 0o700 });
    await writeFile(join(root, ".karst/state/agent-provider.json"), "{\n", { mode: 0o600 });
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const errors: string[] = [];
    let launched = false;
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, [], errors, {
            preferences: nodeAgentProviderPreferencesStore(),
            launchProvider() {
              launched = true;
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(launched).toBe(false);
    expect(errors.at(-1)).toMatch(/saved agent provider preferences are not valid JSON/u);
    // The client is selected before the attach, so nothing is attached to release.
    expect(control.methods).toEqual([]);
  });
});

describe("agent provider client selection", { timeout: 30_000 }, () => {
  it("resolves Claude Continue to a trusted profile UUID before launch", async () => {
    const root = await project();
    const id = "11111111-1111-4111-8111-111111111111";
    const profile = join(root, ".karst", "claude-session-profiles", `paa1_${"b".repeat(32)}`);
    const projectDir = join(profile, "projects", "-project");
    await mkdir(projectDir, { recursive: true });
    await writeFile(
      join(projectDir, `${id}.jsonl`),
      `${JSON.stringify({ sessionId: id, cwd: root })}\n`,
    );
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const seen: ProviderCommand[] = [];
    try {
      expect(
        await runAgentCli(
          ["--harness", "claude", "--continue"],
          agentDependencies(root, [], [], {
            ...claudeOnPath(true),
            launchProvider(command) {
              seen.push(command);
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(0);
    } finally {
      await control.close();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.argv.slice(-2)).toEqual(["--resume", id]);
    expect(seen[0]!.environmentOverlay.CLAUDE_CONFIG_DIR).toBe(profile);
  });

  it("names a Claude client in its attach, so the grant's prompt omits Pi's update_plan", async () => {
    for (const [args, harness] of [
      [[], undefined],
      [["--harness", "claude"], "claude"],
    ] as const) {
      const root = await project();
      const control = await listenFakeControl(
        root,
        encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
      );
      try {
        expect(
          await runAgentCli(
            [...args],
            agentDependencies(root, [], [], {
              ...claudeOnPath(true),
              launchProvider() {
                return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
              },
            }),
          ),
        ).toBe(0);
      } finally {
        await control.close();
      }
      expect(control.attachHarnesses).toEqual([harness]);
    }
  });

  it("launches Claude with web tools only under the attached grant's full network", async () => {
    for (const [agentNetwork, tools] of [
      ["full", "WebFetch,WebSearch"],
      ["allowlist", ""],
    ] as const) {
      const root = await project();
      const control = await listenFakeControl(
        root,
        encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES", agentNetwork)),
      );
      const seen: ProviderCommand[] = [];
      try {
        expect(
          await runAgentCli(
            ["--harness", "claude"],
            agentDependencies(root, [], [], {
              ...claudeOnPath(true),
              launchProvider(command) {
                seen.push(command);
                return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
              },
            }),
          ),
        ).toBe(0);
      } finally {
        await control.close();
      }
      expect(seen).toHaveLength(1);
      const argv = seen[0]!.argv;
      expect(argv.slice(0, 2), agentNetwork).toEqual(["--tools", tools]);
      expect(
        argv[argv.indexOf("--allowedTools") + 1]!.endsWith(",WebFetch,WebSearch"),
        agentNetwork,
      ).toBe(agentNetwork === "full");
    }
  });

  it("refuses Claude Continue with no saved conversation before launch", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const errors: string[] = [];
    let launched = false;
    try {
      expect(
        await runAgentCli(
          ["--harness", "claude", "--continue"],
          agentDependencies(root, [], errors, {
            ...claudeOnPath(true),
            launchProvider() {
              launched = true;
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(launched).toBe(false);
    expect(errors.at(-1)).toMatch(/^KST_PROVIDER_SESSION_UNSELECTABLE:/u);
    expect(errors.at(-1)).toContain('"reason":"no-session"');
  });

  it("reports an absent Claude as an operator repair", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const errors: string[] = [];
    let launched = false;
    try {
      expect(
        await runAgentCli(
          ["--harness", "claude"],
          agentDependencies(root, [], errors, {
            ...claudeOnPath(false),
            launchProvider() {
              launched = true;
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(launched).toBe(false);
    expect(errors.at(-1)).toMatch(
      /^KST_AGENT_CLIENT_UNAVAILABLE:.*claude is not installed or not on PATH/u,
    );
    expect(errors.at(-1)).toContain("fault=user");
    expect(errors.at(-1)).toContain("repair=install-or-select-agent-client");
    expect(errors.at(-1)).toContain('"reason":"client-missing"');
    expect(errors.at(-1)).toContain('"harnesses":["claude"]');
  });

  it("launches the pinned Pi unprobed and reports it missing from the install as an operator repair", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, [], errors, {
            launchProvider(command) {
              expect(command.harness).toBe("pi");
              throw new ProviderCommandError("client-missing", "Pi is not installed with Karst");
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(errors.at(-1)).toMatch(
      /^KST_AGENT_CLIENT_UNAVAILABLE:.*Pi is not installed with Karst/u,
    );
    expect(errors.at(-1)).toContain("fault=user");
    expect(errors.at(-1)).toContain('"reason":"client-missing"');
    expect(errors.at(-1)).toContain('"harnesses":["pi"]');
  });

  it("reports an unknown harness as an operator selection rather than a system fault", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const errors: string[] = [];
    try {
      expect(await runAgentCli(["--harness", "gpt"], agentDependencies(root, [], errors))).toBe(1);
    } finally {
      await control.close();
    }
    expect(errors.at(-1)).toMatch(
      /^KST_AGENT_CLIENT_UNAVAILABLE:.*"gpt" is not one of claude, pi/u,
    );
    expect(errors.at(-1)).toContain("fault=user");
    expect(errors.at(-1)).toContain('"reason":"invalid-selection"');
  });
});

function realFiles(): AgentCommandDependencies["files"] {
  return {
    async ensureDirectory(path, mode) {
      try {
        await mkdir(path, { mode });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const stats = await lstat(path);
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new Error(`${path} is not a real directory`);
      }
      await chmod(path, mode);
    },
    async replaceFile(path, content, mode) {
      const temporary = `${path}.${randomToken(8, "hex")}.tmp`;
      await writeFile(temporary, content, { mode, flag: "wx" });
      try {
        await chmod(temporary, mode);
        await rename(temporary, path);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    async removeDirectory(path) {
      await rm(path, { recursive: true, force: true });
    },
  };
}

/** The per-launch directories currently under `.karst/tmp/agent`. */
function launchDirectories(agentDir: string): string[] {
  let entries;
  try {
    entries = readdirSync(agentDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(agentDir, entry.name));
}

describe("agent provider file lifecycle", { timeout: 30_000 }, () => {
  it("materializes into a fresh launch directory after attach and removes only that directory on success", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    const agentDir = join(root, ".karst/tmp/agent");
    await mkdir(agentDir, { recursive: true, mode: 0o700 });
    // A file another launcher (or a crashed one) left in the shared parent is not this launch's.
    const foreign = join(agentDir, "mcp-client.json");
    await writeFile(foreign, "stale", { mode: 0o600 });
    const output: string[] = [];
    const errors: string[] = [];
    let observed: { parentMode: number; launchMode: number; client: string } | undefined;
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: realFiles(),
            launchProvider() {
              const [launch] = launchDirectories(agentDir);
              expect(launchDirectories(agentDir)).toHaveLength(1);
              const client = join(launch!, "mcp-client.json");
              expect(lstatSync(client).mode & 0o777).toBe(0o600);
              expect(lstatSync(join(launch!, "pi-mcp-bridge.json")).mode & 0o777).toBe(0o600);
              observed = {
                parentMode: lstatSync(agentDir).mode & 0o777,
                launchMode: lstatSync(launch!).mode & 0o777,
                client: readFileSync(client, "utf8"),
              };
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(0);
    } finally {
      await control.close();
    }
    expect(observed?.parentMode).toBe(0o700);
    expect(observed?.launchMode).toBe(0o700);
    expect(observed?.client).toContain("one-use-credential");
    expect(launchDirectories(agentDir)).toEqual([]);
    expect(readFileSync(foreign, "utf8")).toBe("stale");
    expect(errors).toEqual([]);
  });

  it("removes provider files on a handled provider-launch failure", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    const agentDir = join(root, ".karst/tmp/agent");
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: realFiles(),
            launchProvider() {
              const [launch] = launchDirectories(agentDir);
              expect(lstatSync(join(launch!, "mcp-client.json")).isFile()).toBe(true);
              throw new Error("handled provider launch failure");
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(launchDirectories(agentDir)).toEqual([]);
    expect(errors.at(-1)).toMatch(/handled provider launch failure/u);
  });

  it("does not materialize provider files when the service is absent", async () => {
    const root = await project();
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    expect(
      await runAgentCli(
        [],
        agentDependencies(root, output, errors, {
          files: {
            async ensureDirectory(path: string) {
              created.push(path);
            },
            async replaceFile() {
              throw new Error("replaceFile must not run before attach");
            },
            async removeDirectory() {},
          },
        }),
      ),
    ).toBe(1);
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_SERVICE_NOT_RUNNING:/u);
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not create .karst/tmp when the service-owned directory is absent after attach", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded, { tmp: false });
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(created).toEqual([]);
    expect(created.includes(join(root, ".karst/tmp"))).toBe(false);
    expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*directory-unavailable/u);
    await expect(lstat(join(root, ".karst/tmp"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(control.methods).toContain("detach-agent");
  });

  it("removes mcp-client credential residue after a handled second-replace failure", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    const agentDir = join(root, ".karst/tmp/agent");
    const files = realFiles();
    let replaces = 0;
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              ensureDirectory: files.ensureDirectory,
              async replaceFile(path, content, mode) {
                replaces += 1;
                if (replaces === 2) throw new Error("injected second replace failure");
                await files.replaceFile(path, content, mode);
              },
              removeDirectory: files.removeDirectory,
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(replaces).toBe(2);
    expect(launchDirectories(agentDir)).toEqual([]);
    expect(errors.at(-1)).toMatch(/injected second replace failure/u);
    expect(control.methods).toContain("detach-agent");
  });

  it("retries partial-write cleanup from the attachment finally", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const agentDir = join(root, ".karst/tmp/agent");
    const files = realFiles();
    let replaces = 0;
    let removalAttempts = 0;
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              ensureDirectory: files.ensureDirectory,
              async replaceFile(path, content, mode) {
                replaces += 1;
                if (replaces === 2) throw new Error("injected second replace failure");
                await files.replaceFile(path, content, mode);
              },
              async removeDirectory(path) {
                removalAttempts += 1;
                if (removalAttempts === 1) throw new Error("injected first cleanup failure");
                await files.removeDirectory(path);
              },
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(removalAttempts).toBe(2);
    expect(launchDirectories(agentDir)).toEqual([]);
    expect(errors.at(-1)).toMatch(/injected second replace failure/u);
    expect(control.methods).toContain("detach-agent");
  });

  it("attempts detach when launch directory removal fails", async () => {
    const root = await project();
    const encoded = encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES"));
    const control = await listenFakeControl(root, encoded);
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              ...realFiles(),
              async removeDirectory() {
                throw new Error("injected removeDirectory failure");
              },
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(errors.at(-1)).toMatch(/injected removeDirectory failure/u);
    expect(control.methods).toEqual(["attach-agent", "detach-agent"]);
  });

  it("reports detach failure after a non-zero provider exit", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            controlChannel: failDetachTransport(),
            launchProvider() {
              return { wait: Promise.resolve({ code: 1, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(errors.at(-1)).toContain("injected detach connection failure");
    expect(control.methods).toEqual(["attach-agent"]);
  });

  it("attempts detach when attached grant verification rejects", async () => {
    const root = await project();
    const tools = Object.freeze([
      Object.freeze({
        name: "apply,revision",
        description: "Apply one exact revision.",
        inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      }),
    ]);
    const manifest = Object.freeze({ tools });
    const grant = fakeGrant("EXACT ATTACHED PROMPT BYTES");
    const decodedButUnverified = Object.freeze({
      ...grant,
      manifest,
      manifestDigest: digestAgentToolManifest(manifest),
    });
    const encoded = encodeAttachment(decodedButUnverified);
    const control = await listenFakeControl(root, encoded);
    const created: string[] = [];
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory(path: string) {
                created.push(path);
              },
              async replaceFile() {},
              async removeDirectory() {},
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(created).toEqual([]);
    expect(errors.at(-1)).toMatch(/duplicate, noncanonical, or invalid/u);
    expect(control.methods).toEqual(["attach-agent", "detach-agent"]);
  });

  it("attempts detach when shutdown coordination rejects after attachment", async () => {
    const root = await project();
    const control = await listenFakeControl(
      root,
      encodeAttachment(fakeGrant("EXACT ATTACHED PROMPT BYTES")),
    );
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            waitForShutdown() {
              throw new Error("injected shutdown coordination failure");
            },
          }),
        ),
      ).toBe(1);
    } finally {
      await control.close();
    }
    expect(errors.at(-1)).toMatch(/injected shutdown coordination failure/u);
    expect(control.methods).toEqual(["attach-agent", "detach-agent"]);
  });
});

describe("agent attachment consumption", { timeout: 30_000 }, () => {
  it("warns on restart-required drift using the attached startup composition, not the saved file", async () => {
    const root = await project();
    const observedDigest = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const grant = fakeGrant("EXACT ATTACHED PROMPT BYTES");
    const encoded = encodeProjectControlAttachmentReply(
      {
        ...PROJECT_FOUNDATION_STATUS,
        session: Object.freeze({ kind: "accepted", head: grant.acceptedHead }),
        configuration: Object.freeze({
          state: "restart-required",
          activeDigest: PROJECT_FOUNDATION_STATUS.configuration.activeDigest,
          observedDigest,
        }),
      },
      grant,
    );
    if (!encoded.ok) throw new Error("restart-required attachment must fit");
    const control = await listenFakeControl(root, encoded.bytes);
    const seen: ProviderCommand[] = [];
    const written = new Map<string, string>();
    const output: string[] = [];
    const errors: string[] = [];
    try {
      expect(
        await runAgentCli(
          [],
          agentDependencies(root, output, errors, {
            files: {
              async ensureDirectory() {},
              async replaceFile(path, content) {
                written.set(path, content);
              },
              async removeDirectory() {},
            },
            launchProvider(command) {
              seen.push(command);
              return { wait: Promise.resolve({ code: 0, signal: null }), kill() {} };
            },
          }),
        ),
      ).toBe(0);
    } finally {
      await control.close();
    }
    expect(output).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^startup: protocols=patch instructionSet=default$/u),
        expect.stringContaining(
          `warning: configuration restart-required; using active startup protocols=patch instructionSet=default activeDigest=${PROJECT_FOUNDATION_STATUS.configuration.activeDigest} observedDigest=${observedDigest}`,
        ),
      ]),
    );
    expect(written.get(seen[0]!.argv[seen[0]!.argv.indexOf("--system-prompt") + 1]!)).toBe(
      "EXACT ATTACHED PROMPT BYTES",
    );
    expect(errors).toEqual([]);
  });
});

function encodeAttachment(grant: ProjectAgentAttachmentGrant): Uint8Array {
  const encoded = encodeProjectControlAttachmentReply(
    Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted", head: grant.acceptedHead }),
    }),
    grant,
  );
  if (!encoded.ok) throw new Error("test attachment must fit the 1 MiB bound");
  return encoded.bytes;
}

async function listenFakeControl(
  root: string,
  attachBytes: Uint8Array,
  options: { readonly tmp?: boolean } = {},
): Promise<{
  close(): Promise<void>;
  readonly methods: string[];
  /** Each attach-agent request's `harness`. */
  readonly attachHarnesses: (string | undefined)[];
}> {
  const detach = encodeProjectControlReply(detachProjectControlReply(PROJECT_FOUNDATION_STATUS));
  await mkdir(join(root, ".karst/sockets"), { recursive: true });
  if (options.tmp !== false) {
    const tmp = join(root, ".karst/tmp");
    await mkdir(tmp, { recursive: true, mode: 0o700 });
    await chmod(tmp, 0o700);
  }
  const methods: string[] = [];
  const attachHarnesses: (string | undefined)[] = [];
  const peer = createServer((socket) => {
    socket.once("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString("utf8").trim()) as {
        method?: string;
        action?: string;
        harness?: string;
      };
      if (typeof request.method === "string" && request.method !== "provider-session") {
        methods.push(request.method);
      }
      if (request.method === "attach-agent") {
        attachHarnesses.push(request.harness);
        socket.end(Buffer.from(attachBytes));
      } else if (request.method === "provider-session") {
        const result =
          request.action === "status"
            ? { kind: "provider-session" as const, inUse: false }
            : request.action === "reserve-transition"
              ? { kind: "provider-session" as const, reservationToken: "a".repeat(32) }
              : { kind: "provider-session" as const };
        socket.end(
          Buffer.from(encodeProjectControlReply(providerSessionProjectControlReply(result))),
        );
      } else {
        socket.end(Buffer.from(detach));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    peer.once("error", reject);
    peer.listen(join(root, ".karst/sockets/control.sock"), resolve);
  });
  return {
    methods,
    attachHarnesses,
    close: () =>
      new Promise((resolve) => {
        peer.close(() => resolve());
      }),
  };
}

function fakeGrant(
  prompt: string,
  agentNetwork: "full" | "allowlist" = "full",
): ProjectAgentAttachmentGrant {
  const head = Object.freeze<ProjectAgentAttachmentGrant["snapshot"]["head"]>({
    sessionId: "session-1",
    walEpoch: "wal-1",
    seq: 1,
    projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  const manifest = Object.freeze({
    tools: projectAuthoringToolSpecsV1(),
  });
  return Object.freeze<ProjectAgentAttachmentGrant>({
    attachmentId: `paa1_${"a".repeat(32)}`,
    credential: "one-use-credential",
    acceptedHead: head,
    protocolIds: Object.freeze(["patch"]),
    instructionSet: [],
    agentNetwork,
    manifest,
    manifestDigest: digestAgentToolManifest(manifest),
    snapshot: Object.freeze({
      revision: 3,
      accepted: Object.freeze({
        acceptedRevisionId: `apr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        acceptedRecordId: `aprr3_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
      head,
      derivationContextId: `dc1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
    prompt,
    promptDigest: digestAgentPromptBytes(prompt),
    promptSections: Object.freeze([{ id: "test", byteLength: Buffer.byteLength(prompt, "utf8") }]),
  });
}
