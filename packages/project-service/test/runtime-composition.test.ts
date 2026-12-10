/**
 * The runtime's two compositions:
 * the one close order, what serving opens only when it listens, and the supervisor it holds. Helm hearing
 * `created-programs` through the real runtime is `helm-application-conversations-runtime.test.ts`'s
 * "lists the program the app chat created until it ends".
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openProjectAuth } from "@karst/auth";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { createProjectAgentCompositionMaterial } from "../src/agent-composition.js";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { validateKarstConfiguration } from "../src/definition.js";
import { HelmSessionSet, type HelmSessionOptions } from "../src/helm-session.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { composeServingInMode } from "../src/same-thread-boundary.js";
import { holdsAppAccount, startNativeReplay, type ServingInputV1 } from "../src/compose-serving.js";
import {
  REPLAY_FILE_PATH,
  createProjectReplaySlot,
  openProjectReplay,
} from "../src/replay-route.js";
import { PROJECT_REPLAY_PATH } from "@karst/chat/replay";
import { nodeHttpEndpoints } from "@karst/os/node";
import { projectStarterRecordMissing } from "../src/diagnostics.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { closeRuntimeInOrder } from "../src/runtime-close.js";
import type { AuthoringPortsV1, HelmAuthoringPortsV1 } from "../src/runtime-boundary.js";
import type { ProjectLifecycleSupervisorV1 } from "../src/project-lifecycle-routes.js";
import { testBoundaryMode } from "./helpers/boundary-mode.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const CONFIGURATION = JSON.stringify({
  data: { database: { kind: "pglite" } },
  agent: { protocols: ["patch"] },
  authoring: { nativeFilesystem: false },
});
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("runtime close order", () => {
  it("rolls a failed open back previews before programs, Helm, refusal, control, then the agent server; a retry skips what closed", async () => {
    const order: string[] = [];
    let failControl = true;
    const record = (name: string) => () => {
      order.push(name);
    };
    const steps = {
      previews: record("previews"),
      programs: record("programs"),
      templates: record("templates"),
      helm: record("helm"),
      refuseControl: record("refuse-control"),
      control: () => {
        order.push("control");
        if (failControl) throw new Error("control close failed");
      },
      agent: record("agent"),
      attachments: record("attachments"),
      dependencyTransactions: Promise.resolve(),
      session: record("session"),
      worker: record("worker"),
      listener: record("listener"),
      authorities: record("authorities"),
    };
    const completed = new Set<string>();
    await expect(closeRuntimeInOrder(steps, completed, "rollback failed")).rejects.toThrow(
      "control close failed",
    );
    expect(order).toEqual([
      "previews",
      "programs",
      "templates",
      "helm",
      "refuse-control",
      "control",
      "agent",
      "attachments",
      "session",
      "worker",
      "listener",
      "authorities",
    ]);
    order.length = 0;
    failControl = false;
    await closeRuntimeInOrder(steps, completed, "rollback failed");
    expect(order).toEqual(["refuse-control", "control"]);
  });
});

describe("serving's composition", () => {
  it("opens the provider claims, conversation index and run markers only when it listens", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    await writeFile(join(root, "karst.config.json"), CONFIGURATION);
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    for (const directory of ["tmp", "state", "sockets"])
      await mkdir(join(project.karstDirectory, directory), { recursive: true, mode: 0o700 });
    // A claim store that cannot be read: opening it moves it aside (`openWorkingState`).
    const claims = join(project.karstDirectory, "provider-session-claims.json");
    await writeFile(claims, "{");
    const serving = composeServing({
      project,
      dependencies: {
        agentCompositionMaterial: {} as never,
        browserPort: await reserveLoopbackPort(),
      },
      environmentPath: join(root, ".env"),
      authoring: authoringPorts(),
    });
    // Composing opened nothing, and Helm, which holds the stores, cannot start before them.
    expect(await readFile(claims, "utf8")).toBe("{");
    await expect(serving.startHelm({} as never)).rejects.toThrow("Helm starts after the listener");
    await serving.listen(SHELL);
    expect(await readFile(claims, "utf8").catch(() => null)).not.toBe("{");
    await serving.closeHelm();
    await serving.closeListener();
  });

  it("serves a replay only for a replay file: the control route, the native listener and its base URL", async () => {
    for (const withReplay of [false, true]) {
      const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
      roots.push(root);
      await writeFile(join(root, "karst.config.json"), CONFIGURATION);
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      for (const directory of ["tmp", "state", "sockets"])
        await mkdir(join(project.karstDirectory, directory), { recursive: true, mode: 0o700 });
      if (withReplay)
        await writeFile(
          join(root, REPLAY_FILE_PATH),
          JSON.stringify({
            scenario: {
              start: { starter: "empty" },
              turns: [{ prompt: "p", messages: [{ text: "done" }] }],
            },
          }),
        );
      const browserPort = await reserveLoopbackPort();
      const serving = composeServing({
        project,
        dependencies: { agentCompositionMaterial: {} as never, browserPort },
        environmentPath: join(root, ".env"),
        authoring: authoringPorts(),
      });
      await serving.listen(SHELL);
      try {
        // The control route: without the file a read answers 204 (no error in a visitor's console)
        // and a command 404; with it, the gateway asks for a client.
        const control = await fetch(`http://127.0.0.1:${browserPort}${PROJECT_REPLAY_PATH}`);
        expect(control.status).toBe(withReplay ? 403 : 204);
        if (!withReplay) {
          const command = await fetch(`http://127.0.0.1:${browserPort}${PROJECT_REPLAY_PATH}`, {
            method: "POST",
          });
          expect(command.status).toBe(404);
          expect(await command.text()).toBe("project-replay-unavailable");
        }
      } finally {
        await serving.closeHelm();
        await serving.closeListener();
      }

      // The native start's listener and the launch's base URL, from the same opened file.
      const hosts: (string | undefined)[] = [];
      const native = await startNativeReplay(
        createProjectReplaySlot(root, await openProjectReplay(root)),
        {
          endpoints: {
            ...nodeHttpEndpoints,
            serve: (endpoint, handler, options) => {
              hosts.push(endpoint.host);
              return nodeHttpEndpoints.serve(endpoint, handler, options);
            },
          },
        },
      );
      try {
        expect(hosts).toEqual(withReplay ? ["127.0.0.1"] : []);
        if (withReplay)
          expect(native.launch.replayBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\/replay$/u);
        else expect(native.launch).toEqual({});
      } finally {
        await native.close();
      }
    }
  });

  it("logs a replay file's fault as it listens", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    await writeFile(join(root, "karst.config.json"), CONFIGURATION);
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    for (const directory of ["tmp", "state", "sockets"])
      await mkdir(join(project.karstDirectory, directory), { recursive: true, mode: 0o700 });
    await writeFile(join(root, REPLAY_FILE_PATH), "{");
    const serving = composeServing({
      project,
      dependencies: {
        agentCompositionMaterial: {} as never,
        browserPort: await reserveLoopbackPort(),
      },
      environmentPath: join(root, ".env"),
      authoring: authoringPorts(),
    });
    const written = vi.spyOn(process.stderr, "write");
    try {
      await serving.listen(SHELL);
      const lines = written.mock.calls.map(([line]) => String(line));
      expect(lines.filter((line) => line.startsWith("replay: "))).toEqual([
        expect.stringMatching(
          /^replay: \.karst\/state\/replay\.json: .+; karst-replay is not offered\n$/u,
        ),
      ]);
    } finally {
      written.mockRestore();
      await serving.closeHelm();
      await serving.closeListener();
    }
  });

  it("tells an in-place replay load the project holds an app account, or that the store cannot say", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    const auth = await openProjectAuth({
      stateDirectory: join(root, "auth"),
      signup: "open",
      writeTerminal: () => undefined,
    });
    try {
      // A fresh store answers its state with no account.
      expect(await holdsAppAccount(auth.accounts)).toBe(false);
    } finally {
      auth.close();
    }
    const answering = (answer: Awaited<ReturnType<typeof auth.accounts.read>>) => ({
      read: async () => answer,
    });
    const state = { invites: [], appRoles: [] };
    expect(
      await holdsAppAccount(
        answering({
          kind: "done",
          state: { ...state, accounts: [{ id: "u1" } as never] },
        }),
      ),
    ).toBe(true);
    expect(await holdsAppAccount(answering({ kind: "fault", response: new Response(null) }))).toBe(
      true,
    );
  });

  it("gives Helm's context selection the guidance a conversation of its owner is served", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    await writeFile(join(root, "karst.config.json"), CONFIGURATION);
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    for (const directory of ["tmp", "state", "sockets"])
      await mkdir(join(project.karstDirectory, directory), { recursive: true, mode: 0o700 });
    const catalog = createProjectCatalogServing();
    const serving = composeServing({
      project,
      dependencies: {
        agentCompositionMaterial: createProjectAgentCompositionMaterial({
          configuration: validateKarstConfiguration({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["patch"], network: "full" },
          }),
          configurationPath: join(root, "karst.config.json"),
          clientEnabled: true,
          admissionRuntime: "native",
          servingProjection: catalog.servingProjection,
          guidanceServing: catalog.guidanceServing,
          guidanceFor: catalog.forGuidance,
          photoSearch: true,
        }),
        browserPort: await reserveLoopbackPort(),
      },
      environmentPath: join(root, ".env"),
      authoring: authoringPorts(),
    });
    // The started Helm, read off the close call: the options it got are serving's wiring.
    const closed = vi.spyOn(HelmSessionSet.prototype, "close");
    try {
      await serving.listen(SHELL);
      const unused = async (): Promise<never> => {
        throw new Error("unused");
      };
      await serving.startHelm({
        ...HELM_PORTS,
        attachment: { attachConversation: unused, releaseAgent: unused },
      });
      await serving.closeHelm();
      const { options } = closed.mock.contexts[0] as unknown as { options: HelmSessionOptions };
      const images = (ownerUserId: string | undefined) => {
        const answer = options.classifier!.context!(ownerUserId).guidance!.serve(
          "design",
          "Images",
        );
        return "text" in answer ? answer.text : "";
      };
      // On one project: an author's chat has the photo tools, a user's program chat has not.
      expect(images(undefined)).toContain("`photo_search`");
      expect(images("user-ada")).toContain("Without usable images");
      expect(images("user-ada")).not.toContain("photo_search");
    } finally {
      closed.mockRestore();
      await serving.closeHelm();
      await serving.closeListener();
    }
  });

  it("holds `karst start`'s supervisor and offers it to authoring as its lifecycle port", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    await writeFile(join(root, "karst.config.json"), CONFIGURATION);
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    const compose = (projectLifecycle?: ProjectLifecycleSupervisorV1) =>
      composeServing({
        project,
        dependencies: {
          agentCompositionMaterial: {} as never,
          browserPort: 0,
          ...(projectLifecycle === undefined ? {} : { projectLifecycle }),
        },
        environmentPath: join(root, ".env"),
        authoring: authoringPorts(),
      });
    expect(compose().lifecycle).toBeUndefined();
    const calls: string[] = [];
    const fenced = compose({
      requireReset: async () => {
        calls.push("require reset");
        throw projectStarterRecordMissing(join(root, ".karst/starter.json"));
      },
      request: (action) => calls.push(action),
    });
    const lifecycle = fenced.lifecycle!;
    await expect(lifecycle.requireReset()).rejects.toMatchObject({
      code: "KST_STARTER_RECORD_UNUSABLE",
    });
    lifecycle.request("reset");
    // Across a channel the post arrives before the fence's answer.
    await fenced.fence?.();
    expect(calls).toEqual(["require reset", "reset"]);
  });
});

describe("render evidence across the boundary", () => {
  it("finds the `serving` row authoring posted just before the request (C16)", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-compose-serving-"));
    roots.push(root);
    await writeFile(join(root, "karst.config.json"), CONFIGURATION);
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    for (const directory of ["tmp", "state", "sockets"])
      await mkdir(join(project.karstDirectory, directory), { recursive: true, mode: 0o700 });
    const events = createAuthoringEvents(() => undefined);
    const registry = createAgentAttachmentRegistry(join(project.socketsDirectory, "agent.sock"));
    let attachmentId: string | undefined;
    const serving = composeServing({
      project,
      dependencies: {
        agentCompositionMaterial: {
          startup: { configuration: project.configuration },
          // The classifier reads its instruction set's guidance; this project serves none.
          instructionSet: { selection: [] },
          instructionSets: { options: [], groups: [], resolve: () => undefined },
          guidanceServingFor: () => ({ guidanceServing: undefined }),
        } as never,
        browserPort: await reserveLoopbackPort(),
        helmLaunch: {
          preferences: {
            read: async () => ({ harness: "pi", model: "fake/fake-model", reasoning: "low" }),
            replace: async () => undefined,
          },
          ambientEnv: {
            PATH: process.env.PATH,
            HOME: root,
            PI_FAKE_SCENARIO: "{}",
            PI_CODING_AGENT_DIR: join(root, "pi-agent"),
          },
          spawn: (command, env) =>
            spawn(process.execPath, [FAKE_PI, ...command.argv], {
              cwd: command.cwd,
              env: { ...env },
              stdio: ["pipe", "pipe", "pipe"],
            }),
          piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
          stopGraceMs: 300,
        },
      },
      environmentPath: join(root, ".env"),
      authoring: { ...authoringPorts(), events },
    });
    await serving.listen(SHELL);
    const helm: HelmAuthoringPortsV1 = {
      attachment: {
        async attachConversation() {
          const lease = registry.attach(HEAD);
          attachmentId = lease.attachmentId;
          events.post({
            kind: "agent-attachments",
            attachments: { live: [lease.attachmentId], held: [] },
          });
          return { ...lease, prompt: "SYSTEM PROMPT", manifest: { tools: TOOLS } } as never;
        },
        releaseAgent: async () => undefined,
      },
      ...HELM_PORTS,
    };
    await serving.startHelm(helm);
    try {
      // A program chat's child holds the attachment: its record answers the request.
      await serving.programChild("hold", "program-1");
      const request = { acceptedRecordId: "aprr3_b3:saved", paths: ["src/app.tsx"] };
      await expect(serving.renderEvidence(attachmentId!, request)).resolves.toEqual({
        outcome: "not-observed",
        reason: "not-served",
      });
      // Authoring emits `serving` before the save replies; the request follows at once.
      events.post({
        kind: "activity",
        event: {
          kind: "serving",
          revision: 2,
          acceptedRevisionId: "apr2_b3:saved",
          acceptedRecordId: "aprr3_b3:saved",
          acceptedHead: HEAD,
          publicationRef: "pp1_saved",
          versionId: "v",
          promotionCursor: { epoch: "e", seq: 2 },
        },
      });
      await expect(serving.renderEvidence(attachmentId!, request)).resolves.toEqual({
        outcome: "not-observed",
        reason: "no-page",
      });
      // No child holds a terminal's attachment: no field.
      await expect(serving.renderEvidence("terminal", request)).resolves.toBeUndefined();
      // An app request answers a finished tool result: no tab runs one, so the coded refusal.
      for (const [id, asked] of [
        [attachmentId!, { kind: "observe", intent: "List orders", route: "/orders" }],
        [
          "terminal",
          { kind: "act", intent: "Go back", snapshotId: "pc1", steps: [{ kind: "back" }] },
        ],
      ] as const)
        await expect(serving.appRequest(id, asked)).resolves.toMatchObject({
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_APP_OBSERVATION_UNAVAILABLE",
              repair: {
                id: "follow-app-refusal",
                params: {
                  reason: "app-detached",
                  tool: asked.kind === "act" ? "app_act" : "app_observe",
                },
              },
            },
          ],
        });
    } finally {
      await serving.closeHelm();
      await serving.closeListener();
    }
  });
});

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const HEAD = Object.freeze({ sessionId: "s", walEpoch: "e", seq: 2, projectId: "p" });
const TOOLS = [
  { name: "inspect", description: "Inspect the project.", inputSchema: { type: "object" } },
];
const SHELL = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  programRuntimeJavascript: bytes("program runtime js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
}).data();

/** Authoring's ports to Helm, but for the attachments. */
const HELM_PORTS: Omit<HelmAuthoringPortsV1, "attachment"> = {
  writerHolds: {} as never,
  createdPrograms: async () => [],
  programs: {
    conversation: async () => null,
    link: async () => undefined,
  },
  confirmOperation: {} as never,
  programCurrent: {} as never,
  latestAcceptedRevision: async () => null,
  draftOnly: {} as never,
  classifierProgramContext: {} as never,
};

/** Serving composed in the test lane's boundary mode. */
const composeServing = (input: ServingInputV1) => composeServingInMode(testBoundaryMode(), input);

function authoringPorts(): AuthoringPortsV1 {
  return {
    events: createAuthoringEvents(() => undefined),
    portsWired: Promise.resolve(),
    emitActivity: () => undefined,
    requests: {} as never,
    controlMembers: new Promise<never>(() => undefined),
    checkAttachments: async () => undefined,
    locateStatement: async () => undefined,
    acceptedCollections: async () => null,
    resources: async () => [],
    servedRefused: () => undefined,
  };
}
