import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { createConnection, createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import {
  chmod,
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  PROJECT_CONTROL_STATUS_REVISION,
  PROJECT_FOUNDATION_STATUS,
  confirmationProjectControlReply,
  decodeProjectControlRequest,
  detachProjectControlReply,
  encodeProjectControlAttachmentReply,
  encodeProjectControlReply,
  inspectProjectControlReply,
  startControlServer,
  validateProjectRoot,
  type ProjectAgentAttachmentGrant,
  type ProjectControlStatus,
  type ValidatedProjectRoot,
} from "@karst/project-service";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { renderProjectStatus } from "../src/project/command-common.js";
import {
  attachAgentControl,
  confirmProjectControl,
  CONTROL_REPLY_TIMEOUTS,
  detachAgentControl,
  inspectControlServer,
} from "../src/project/control-client.js";
import { runStartCli, type ProjectCommandDependencies } from "../src/project/commands.js";
import { CONFIRM_USAGE, runConfirmCli } from "../src/project/confirm-command.js";
import { runInspectCli } from "../src/project/inspect-command.js";
import { createColors } from "../src/project/dev-output.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture";
import { nodeDuplexChannel } from "@karst/os/node";

const roots: string[] = [];
const require = createRequire(import.meta.url);

async function tempRoot(prefix = "karst-project-foundation-"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const CONFIG = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  authoring: Object.freeze({ nativeFilesystem: true }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
});

async function project(configuration: unknown = CONFIG): Promise<string> {
  const root = await tempRoot();
  await writeFile(join(root, "karst.config.json"), `${JSON.stringify(configuration)}\n`, "utf8");
  return root;
}

/** The opening scaffold a dev run bootstraps, and the edit that lands the next revision. */
const OPENING_APP = "export default function App() { return <main>Opening</main>; }\n";
const SUCCESSOR_APP = "export default function App() { return <main>Successor</main>; }\n";

/** A rendered terminal `serving` line, and the revision it reports. */
const SERVING_LINE = /^\d{2}:\d{2}:\d{2} ✓ revision (\d+) serving\b/u;

/** `project()` alone is `needs-bootstrap`; one module gives the service a revision to accept. */
async function projectWithApp(): Promise<string> {
  const root = await project();
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/app.tsx"), OPENING_APP, "utf8");
  return root;
}

async function validated(root: string): Promise<ValidatedProjectRoot> {
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

const NODE_ENV_WARNING =
  /^\(node:\d+\) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set\.\n(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n)?/u;

function processStderr(text: string): string {
  return text.replace(NODE_ENV_WARNING, "");
}

/** Shortened reply bounds, so timeout cases do not wait out the production ones. */
const SHORT_REPLY_TIMEOUTS = Object.freeze({ inspectMs: 500, transactionMs: 5_000 });

function commandDependencies(
  root: string,
  output: string[],
  errors: string[],
  overrides: Partial<ProjectCommandDependencies> = {},
): ProjectCommandDependencies {
  return {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait: Promise.resolve(), cancel: () => undefined }),
    startProjectService: startTestProjectService,
    io: {
      out: (message) => output.push(message),
      error: (message) => errors.push(message),
    },
    ...overrides,
  };
}

async function startTestProjectService(
  found: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
) {
  await installTestReleasePackages(found.root);
  const installed = await installTestDependencies(found.root);
  return startNodeProjectService(found, input, {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
  });
}

function countingTransport(): {
  readonly connections: string[];
  readonly transport: ProjectCommandDependencies["controlChannel"];
} {
  const connections: string[] = [];
  return {
    connections,
    transport: {
      ...nodeDuplexChannel,
      connect(path, options) {
        connections.push(path);
        return nodeDuplexChannel.connect(path, options);
      },
    },
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("project control client", () => {
  it("turns a malformed live inspection reply into a protocol diagnostic", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    let peerSocket: ReturnType<typeof createConnection> | undefined;
    const peer = createServer((socket) => {
      peerSocket = socket;
      socket.end("not-json\n");
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });

    await expect(inspectControlServer(found, nodeDuplexChannel)).rejects.toMatchObject({
      code: "KST_CONTROL_PROTOCOL_INVALID",
      repair: { params: { reason: "invalid-json" } },
    });
    peerSocket?.destroy();
    await new Promise<void>((resolve, reject) =>
      peer.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  });

  it("preserves a project host refusal returned by agent attachment", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const peer = createServer((socket) => {
      socket.once("data", () =>
        socket.end(
          `${JSON.stringify({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            ok: false,
            error: { code: "KST_PROJECT_HOST_OPERATION_FAILED", reason: "session-state-failed" },
          })}\n`,
        ),
      );
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(attachAgentControl(found, nodeDuplexChannel)).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "project-foundation", reason: "session-state-failed" },
        },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("refuses a non-inspect success arm for an inspect request", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const peer = createServer((socket) => {
      socket.once("data", () =>
        socket.end(
          encodeProjectControlReply(
            confirmationProjectControlReply({ kind: "stale" }, PROJECT_FOUNDATION_STATUS),
          ),
        ),
      );
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(inspectControlServer(found, nodeDuplexChannel)).rejects.toMatchObject({
        code: "KST_CONTROL_PROTOCOL_INVALID",
        repair: { params: { reason: "invalid-shape" } },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("treats a refused stale socket as stopped and never deletes it", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const backing = join(found.socketsDirectory, "stale-backing.sock");
    const staleServer = createServer();
    await new Promise<void>((resolve, reject) => {
      staleServer.once("error", reject);
      staleServer.listen(backing, resolve);
    });
    await link(backing, found.controlSocketPath);
    await new Promise<void>((resolve, reject) =>
      staleServer.close((error) => (error === undefined ? resolve() : reject(error))),
    );

    await expect(inspectControlServer(found, nodeDuplexChannel)).resolves.toEqual({
      service: "stopped",
    });
    expect((await lstat(found.controlSocketPath)).isSocket()).toBe(true);
  });

  it("reports a peer that closes without a reply as a coded read failure", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const peer = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });

    await expect(inspectControlServer(found, nodeDuplexChannel)).rejects.toMatchObject({
      code: "KST_CONTROL_CONNECTION_FAILED",
      repair: { params: { reason: expect.stringMatching(/^(?:read|write)-failed$/u) } },
    });
    await new Promise<void>((resolve, reject) =>
      peer.close((error) => (error === undefined ? resolve() : reject(error))),
    );
  });

  it("accepts an inspect reply delayed beyond cold-start module loading", async () => {
    // A cold service can take 2.5 s to load its modules; the production bound covers that.
    expect(CONTROL_REPLY_TIMEOUTS.inspectMs).toBeGreaterThan(2_500);
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const peer = createServer({ allowHalfOpen: true }, (socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () => {
        const delay = setTimeout(
          () =>
            socket.end(
              encodeProjectControlReply(inspectProjectControlReply(PROJECT_FOUNDATION_STATUS)),
            ),
          250,
        );
        socket.once("close", () => clearTimeout(delay));
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(
        inspectControlServer(found, nodeDuplexChannel, SHORT_REPLY_TIMEOUTS),
      ).resolves.toEqual({
        service: "running",
        status: PROJECT_FOUNDATION_STATUS,
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("bounds an inspection that never replies", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    let peerSocket: ReturnType<typeof createConnection> | undefined;
    const peer = createServer({ allowHalfOpen: true }, (socket) => {
      peerSocket = socket;
      socket.resume();
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(
        inspectControlServer(found, nodeDuplexChannel, SHORT_REPLY_TIMEOUTS),
      ).rejects.toMatchObject({
        code: "KST_CONTROL_CONNECTION_FAILED",
        repair: { params: { reason: "read-failed" } },
      });
    } finally {
      peerSocket?.destroy();
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("keeps ordinary inspect replies on the 64 KiB bound", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const peer = createServer((socket) => {
      socket.once("data", () => {
        socket.end(Buffer.alloc(PROJECT_CONTROL_MAX_FRAME_BYTES + 1, 0x61));
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(inspectControlServer(found, nodeDuplexChannel)).rejects.toMatchObject({
        code: "KST_CONTROL_PROTOCOL_INVALID",
        repair: { params: { reason: "oversized-frame" } },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("admits an attach-agent reply through exactly 1 MiB and refuses one extra byte", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const grant = attachmentGrant("prompt");
    const status = attachmentStatus(grant);
    const initial = encodeProjectControlAttachmentReply(status, {
      ...grant,
      prompt: "",
      promptDigest: digestAgentPromptBytes(""),
      promptSections: Object.freeze([{ id: "test", byteLength: 0 }]),
    });
    if (!initial.ok) throw new Error("empty prompt attachment must fit");
    let exactPrompt = "x".repeat(
      PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES - initial.bytes.byteLength,
    );
    let exact = encodeProjectControlAttachmentReply(status, {
      ...grant,
      prompt: exactPrompt,
      promptDigest: digestAgentPromptBytes(exactPrompt),
      promptSections: Object.freeze([
        { id: "test", byteLength: Buffer.byteLength(exactPrompt, "utf8") },
      ]),
    });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (exact.ok && exact.bytes.byteLength === PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES) break;
      exactPrompt = exact.ok ? `${exactPrompt}x` : exactPrompt.slice(0, -1);
      exact = encodeProjectControlAttachmentReply(status, {
        ...grant,
        prompt: exactPrompt,
        promptDigest: digestAgentPromptBytes(exactPrompt),
        promptSections: Object.freeze([
          { id: "test", byteLength: Buffer.byteLength(exactPrompt, "utf8") },
        ]),
      });
    }
    if (!exact.ok) throw new Error("exact-limit attachment must fit");
    expect(exact.bytes.byteLength).toBe(PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES);

    let connections = 0;
    const peer = createServer((socket) => {
      socket.once("data", () => {
        connections += 1;
        const payload =
          connections === 1 ? exact.bytes : Buffer.concat([exact.bytes, Buffer.from("y")]);
        socket.end(payload);
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      const attached = await attachAgentControl(found, nodeDuplexChannel);
      expect(attached.attachment.snapshot.head).toEqual(attached.attachment.acceptedHead);
      expect(attached.attachment.prompt).toBe(exactPrompt);
      expect(attached.attachment.promptDigest).toBe(digestAgentPromptBytes(exactPrompt));
      await expect(attachAgentControl(found, nodeDuplexChannel)).rejects.toMatchObject({
        code: "KST_CONTROL_PROTOCOL_INVALID",
        repair: { params: { reason: "oversized-frame" } },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  }, 15_000);

  it("does not apply the short inspect timeout to a live attach transaction", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const grant = attachmentGrant("prompt");
    const encoded = encodeProjectControlAttachmentReply(attachmentStatus(grant), grant);
    if (!encoded.ok) throw new Error("attachment reply must fit");
    let peerSocket: ReturnType<typeof createConnection> | undefined;
    const peer = createServer({ allowHalfOpen: true }, (socket) => {
      peerSocket = socket;
      socket.once("data", () => {
        setTimeout(() => socket.end(encoded.bytes), SHORT_REPLY_TIMEOUTS.inspectMs * 2);
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(
        attachAgentControl(found, nodeDuplexChannel, SHORT_REPLY_TIMEOUTS),
      ).resolves.toMatchObject({
        attachment: { attachmentId: grant.attachmentId },
      });
    } finally {
      peerSocket?.destroy();
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("does not apply the short inspect timeout to a live detach transaction", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const grant = attachmentGrant("prompt");
    const encoded = encodeProjectControlReply(detachProjectControlReply(PROJECT_FOUNDATION_STATUS));
    let peerSocket: ReturnType<typeof createConnection> | undefined;
    const peer = createServer({ allowHalfOpen: true }, (socket) => {
      peerSocket = socket;
      socket.once("data", () => {
        setTimeout(() => socket.end(encoded), SHORT_REPLY_TIMEOUTS.inspectMs * 2);
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      await expect(
        detachAgentControl(found, nodeDuplexChannel, grant, SHORT_REPLY_TIMEOUTS),
      ).resolves.toEqual(PROJECT_FOUNDATION_STATUS);
    } finally {
      peerSocket?.destroy();
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("confirms only the inspected patch id and candidate key", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const head = Object.freeze({
      sessionId: "session-1",
      walEpoch: "wal-1",
      seq: 4,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const acceptedRevisionId = `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const acceptedRecordId = `aprr3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const candidateKey = Object.freeze({
      workspace: Object.freeze({
        attachmentId: "attachment-1",
        bindingIncarnation: 1,
        generation: 2,
        contentId: "b3:workspace",
      }),
      head,
      derivationFingerprint: "b3:derivation",
    });
    const held = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted" as const, head }),
      bindingMode: "filesystem-writer" as const,
      bindingPhase: "awaiting-confirmation" as const,
      confirmation: Object.freeze({ kind: "required" as const, patchId: "patch-1", candidateKey }),
    });
    const accepted = Object.freeze({
      ...held,
      bindingPhase: "synced" as const,
      confirmation: Object.freeze({ kind: "none" as const }),
      delivery: Object.freeze({
        kind: "pending" as const,
        acceptedHead: head,
        acceptedRevisionId,
        acceptedRecordId,
        stage: "publication-pending" as const,
      }),
    });
    const inspectBytes = encodeProjectControlReply(inspectProjectControlReply(held));
    const confirmBytes = encodeProjectControlReply(
      confirmationProjectControlReply({ kind: "accepted", acceptedHead: head }, accepted),
    );
    const requests: unknown[] = [];
    const peer = createServer({ allowHalfOpen: true }, (socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("end", () => {
        const request = decodeProjectControlRequest(Buffer.concat(chunks));
        requests.push(request);
        if (request.method === "inspect") {
          socket.end(inspectBytes);
          return;
        }
        // Confirm shares attach/detach's transaction bound, which the cases above prove.
        socket.end(confirmBytes);
      });
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("error", reject);
      peer.listen(found.controlSocketPath, resolve);
    });
    try {
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runConfirmCli(["patch-1"], commandDependencies(found.root, output, errors)),
      ).toBe(0);
      expect(errors).toEqual([]);
      expect(output).toEqual(
        expect.arrayContaining([
          "confirmation: accepted",
          "binding-phase: synced",
          `delivery: pending stage=publication-pending accepted={sessionId=session-1 epoch=wal-1 seq=4 projectId=${head.projectId}}`,
        ]),
      );
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({ method: "inspect" });
      expect(requests[1]).toEqual({
        protocol: "project-control",
        revision: 12,
        method: "confirm",
        patchId: "patch-1",
        candidateKey,
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        peer.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it.each([
    ["stale", Object.freeze({ kind: "stale" as const })],
    ["unavailable", Object.freeze({ kind: "unavailable" as const })],
    ["confirmation-required", Object.freeze({ kind: "confirmation-required" as const })],
    ["rejected", Object.freeze({ kind: "rejected" as const })],
    [
      "accepted",
      Object.freeze({
        kind: "accepted" as const,
        acceptedHead: Object.freeze({
          sessionId: "session-1",
          walEpoch: "wal-1",
          seq: 5,
          projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      }),
    ],
  ] as const)(
    "routes the %s confirmation outcome through the real control server",
    async (_label, outcome) => {
      const found = await validated(await project());
      const candidateKey = Object.freeze({
        workspace: Object.freeze({
          attachmentId: "attachment-1",
          bindingIncarnation: 1,
          generation: 2,
          contentId: "b3:workspace",
        }),
        head: Object.freeze({
          sessionId: "session-1",
          walEpoch: "wal-1",
          seq: 4,
          projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
        derivationFingerprint: "b3:derivation",
      });
      const status = Object.freeze({
        ...PROJECT_FOUNDATION_STATUS,
        bindingMode: "filesystem-writer" as const,
        bindingPhase: "awaiting-confirmation" as const,
        confirmation: Object.freeze({
          kind: "required" as const,
          patchId: "patch-1",
          candidateKey,
        }),
      });
      let confirmed: unknown;
      const server = await startControlServer(
        found,
        {
          fs: nodeControlFileSystem,
          channel: nodeDuplexChannel,
          randomToken: () => "aaaaaaaa",
        },
        {
          status: () => status,
          confirm: async (request) => {
            confirmed = request;
            return outcome;
          },
        },
      );
      try {
        const result = await confirmProjectControl(found, nodeDuplexChannel, "patch-1");
        expect(result.outcome).toEqual(outcome);
        expect(confirmed).toEqual({ kind: "workspace", patchId: "patch-1", candidateKey });
      } finally {
        await server.close();
      }
    },
  );

  it("confirms a second conversation's working-draft acceptance and renders both", async () => {
    const found = await validated(await project());
    const first = `ati1_b3:${"8".repeat(32)}` as const;
    const second = `ati1_b3:${"9".repeat(32)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const basis = Object.freeze({
      sessionId: "draft-session",
      walEpoch: "draft-epoch",
      seq: 12,
      projectId,
    });
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      bindingMode: "agent-writer",
      bindingPhase: "observing",
      confirmation: Object.freeze({
        kind: "agent-working-draft" as const,
        operations: Object.freeze([
          Object.freeze({
            operationId: first,
            basis,
            classification: Object.freeze({
              reasons: Object.freeze(["visibility-widening"] as const),
            }),
          }),
          Object.freeze({
            operationId: second,
            basis,
            classification: Object.freeze({
              reasons: Object.freeze(["removes-authored-objects"] as const),
            }),
          }),
        ] as const),
      }),
    });
    let confirmed: unknown;
    const server = await startControlServer(
      found,
      {
        fs: nodeControlFileSystem,
        channel: nodeDuplexChannel,
        randomToken: () => "aaaaaaaa",
      },
      {
        status: () => status,
        confirm: async (request) => {
          confirmed = request;
          return { kind: "accepted" as const, acceptedHead: { ...basis, seq: 13 } };
        },
      },
    );
    try {
      // The second listed operation is reachable: revision 3 parks nothing and
      // one process serves several conversations.
      const result = await confirmProjectControl(found, nodeDuplexChannel, second);
      expect(result.outcome).toEqual({ kind: "accepted", acceptedHead: { ...basis, seq: 13 } });
      expect(confirmed).toEqual({ kind: "agent", operationId: second });
      expect(renderProjectStatus(status)).toContain(
        `confirmation: agent-working-draft operationId=${first} ` +
          `basis={sessionId=draft-session epoch=draft-epoch seq=12 projectId=${projectId}} ` +
          "classification={reasons=[visibility-widening]} | " +
          `operationId=${second} ` +
          `basis={sessionId=draft-session epoch=draft-epoch seq=12 projectId=${projectId}} ` +
          "classification={reasons=[removes-authored-objects]}",
      );
      await expect(
        confirmProjectControl(found, nodeDuplexChannel, `ati1_b3:${"1".repeat(32)}`),
      ).rejects.toThrow(/does not match a pending working-draft acceptance/u);
    } finally {
      await server.close();
    }
  });

  it("answers a working-draft operation's misfits with --choices, and prints them while it still asks", async () => {
    const found = await validated(await project());
    const operationId = `ati1_b3:${"8".repeat(32)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const basis = Object.freeze({
      sessionId: "draft-session",
      walEpoch: "draft-epoch",
      seq: 12,
      projectId,
    });
    const misfit = {
      id: "enum/todo/status/archived",
      kind: "enum" as const,
      entity: "todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [{ action: "map-value" as const, to: "done", rows: 3 }],
      blockedBy: [{ entity: "comment", field: "todo", rows: 1 }],
    };
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      bindingMode: "agent-writer",
      bindingPhase: "observing",
      confirmation: Object.freeze({
        kind: "agent-working-draft" as const,
        operations: Object.freeze([
          Object.freeze({
            operationId,
            basis,
            classification: Object.freeze({ reasons: [], misfits: [misfit] }),
          }),
        ] as const),
      }),
    });
    const confirmed: unknown[] = [];
    const server = await startControlServer(
      found,
      { fs: nodeControlFileSystem, channel: nodeDuplexChannel, randomToken: () => "aaaaaaaa" },
      {
        status: () => status,
        confirm: async (request) => {
          confirmed.push(request);
          return "choices" in request
            ? { kind: "accepted" as const, acceptedHead: { ...basis, seq: 13 } }
            : {
                kind: "confirmation-required" as const,
                diagnostics: [
                  {
                    code: "KST_CONFIRMATION_STALE",
                    fault: "user" as const,
                    message: "The rows that do not fit changed",
                    repair: {
                      id: "reconfirm-pending-change",
                      params: { reason: "misfits-changed" },
                    },
                  },
                ],
              };
        },
      },
    );
    try {
      const output: string[] = [];
      const errors: string[] = [];
      const dependencies = commandDependencies(found.root, output, errors);
      expect(await runConfirmCli([operationId], dependencies)).toBe(0);
      expect(output.slice(0, 6)).toEqual([
        "confirmation: confirmation-required",
        'KST_CONFIRMATION_STALE: The rows that do not fit changed repair=reconfirm-pending-change params={"reason":"misfits-changed"}',
        'misfit enum/todo/status/archived: 3 row(s) of todo.status do not fit (value "archived")',
        '  option {"action":"map-value","to":"done"}: 3 row(s)',
        "  delete not offered: 1 row(s) of comment.todo reference these rows",
        `retry: karst confirm ${operationId} --choices '{"enum/todo/status/archived":<option>}'`,
      ]);
      expect(renderProjectStatus(status).join("\n")).toContain(
        "classification={reasons=[] misfits=[enum/todo/status/archived]}",
      );
      output.length = 0;
      const choices = { [misfit.id]: { action: "map-value", to: "done" } };
      expect(
        await runConfirmCli([operationId, "--choices", JSON.stringify(choices)], dependencies),
      ).toBe(0);
      expect(output[0]).toBe("confirmation: accepted");
      expect(confirmed).toEqual([
        { kind: "agent", operationId },
        { kind: "agent", operationId, choices },
      ]);
      // Choices the contract does not define are a usage error; nothing is sent.
      expect(
        await runConfirmCli([operationId, "--choices", '{"x":{"action":"rename"}}'], dependencies),
      ).toBe(2);
      expect(await runConfirmCli([operationId, "--choices", "{"], dependencies)).toBe(2);
      expect(errors).toEqual([CONFIRM_USAGE, CONFIRM_USAGE]);
      expect(confirmed).toHaveLength(2);
      // Choices answer only a working-draft operation.
      await expect(
        confirmProjectControl(
          found,
          nodeDuplexChannel,
          `dep1_b3:${"c".repeat(32)}`,
          choices as never,
        ),
      ).rejects.toThrow(/only an agent working-draft confirmation takes misfit choices/u);
    } finally {
      await server.close();
    }
  });

  it("answers a working-draft operation's rename questions with --renames, and prints them while it still asks", async () => {
    const found = await validated(await project());
    const operationId = `ati1_b3:${"8".repeat(32)}` as const;
    const projectId = `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const basis = Object.freeze({
      sessionId: "draft-session",
      walEpoch: "draft-epoch",
      seq: 12,
      projectId,
    });
    const question = {
      id: "rename/field/Todo/title",
      kind: "field" as const,
      entity: "Todo",
      from: "title",
      options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
    };
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      bindingMode: "agent-writer",
      bindingPhase: "observing",
      confirmation: Object.freeze({
        kind: "agent-working-draft" as const,
        operations: Object.freeze([
          Object.freeze({
            operationId,
            basis,
            classification: Object.freeze({ reasons: [], renameQuestions: [question] }),
          }),
        ] as const),
      }),
    });
    const confirmed: unknown[] = [];
    const server = await startControlServer(
      found,
      { fs: nodeControlFileSystem, channel: nodeDuplexChannel, randomToken: () => "aaaaaaaa" },
      {
        status: () => status,
        confirm: async (request) => {
          confirmed.push(request);
          return "renames" in request
            ? { kind: "accepted" as const, acceptedHead: { ...basis, seq: 13 } }
            : { kind: "confirmation-required" as const };
        },
      },
    );
    try {
      const output: string[] = [];
      const errors: string[] = [];
      const dependencies = commandDependencies(found.root, output, errors);
      expect(await runConfirmCli([operationId], dependencies)).toBe(0);
      expect(output.slice(0, 5)).toEqual([
        "confirmation: confirmation-required",
        "rename question rename/field/Todo/title: field Todo.title is removed; is it renamed?",
        '  option {"action":"rename","to":"name"}',
        '  option {"action":"unrelated"}',
        `retry: karst confirm ${operationId} --renames '{"rename/field/Todo/title":<option>}'`,
      ]);
      expect(renderProjectStatus(status).join("\n")).toContain(
        "classification={reasons=[] renameQuestions=[rename/field/Todo/title]}",
      );
      output.length = 0;
      const renames = { [question.id]: { action: "rename", to: "name" } };
      expect(
        await runConfirmCli([operationId, "--renames", JSON.stringify(renames)], dependencies),
      ).toBe(0);
      expect(output[0]).toBe("confirmation: accepted");
      expect(confirmed).toEqual([
        { kind: "agent", operationId },
        { kind: "agent", operationId, renames },
      ]);
      // Answers the contract does not define, or a repeated option, are a usage error; nothing is sent.
      expect(
        await runConfirmCli(
          [operationId, "--renames", '{"rename/field/Todo/title":{"action":"rename"}}'],
          dependencies,
        ),
      ).toBe(2);
      expect(
        await runConfirmCli([operationId, "--renames", "{}", "--renames", "{}"], dependencies),
      ).toBe(2);
      expect(errors).toEqual([CONFIRM_USAGE, CONFIRM_USAGE]);
      expect(confirmed).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it("refuses confirm usage without contacting the project service", async () => {
    const root = await tempRoot();
    const output: string[] = [];
    const errors: string[] = [];
    const counted = countingTransport();
    expect(
      await runConfirmCli(
        [],
        commandDependencies(root, output, errors, {
          controlChannel: counted.transport,
        }),
      ),
    ).toBe(2);
    expect(errors).toEqual([CONFIRM_USAGE]);
    expect(counted.connections).toEqual([]);
    expect(
      await runConfirmCli(
        ["one", "two"],
        commandDependencies(root, output, errors, {
          controlChannel: counted.transport,
        }),
      ),
    ).toBe(2);
    expect(counted.connections).toEqual([]);
  });
});

function attachmentGrant(prompt: string): ProjectAgentAttachmentGrant {
  const head = Object.freeze({
    sessionId: "session-1",
    walEpoch: "wal-1",
    seq: 1,
    projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  const manifest = Object.freeze({
    tools: Object.freeze([
      Object.freeze({
        name: "apply_revision",
        description: "Apply one exact revision.",
        inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      }),
    ]),
  });
  return Object.freeze({
    attachmentId: "paa1_attachment",
    credential: "credential",
    acceptedHead: head,
    protocolIds: Object.freeze(["patch"]),
    instructionSet: [],
    agentNetwork: "full",
    manifest,
    manifestDigest: digestAgentToolManifest(manifest),
    snapshot: Object.freeze({
      revision: 3 as const,
      accepted: Object.freeze({
        acceptedRevisionId: `apr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
        acceptedRecordId: `aprr3_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      }),
      head,
      derivationContextId: `dc1_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    }),
    prompt,
    promptDigest: digestAgentPromptBytes(prompt),
    promptSections: Object.freeze([{ id: "test", byteLength: Buffer.byteLength(prompt, "utf8") }]),
  });
}

function attachmentStatus(grant: ProjectAgentAttachmentGrant): ProjectControlStatus {
  return Object.freeze({
    ...PROJECT_FOUNDATION_STATUS,
    session: Object.freeze({ kind: "accepted", head: grant.acceptedHead }),
  });
}

describe("project command files", () => {
  it("keep parsing, rendering, and the control client without copied owners or later machinery", async () => {
    const projectFiles = [
      "commands.ts",
      "command-common.ts",
      "inspect-command.ts",
      "confirm-command.ts",
      "database-cleanup-command.ts",
      "reprint-command.ts",
      "control-client.ts",
    ];
    const sources = await Promise.all(
      projectFiles.map((name) =>
        readFile(new URL(`../src/project/${name}`, import.meta.url), "utf8"),
      ),
    );
    const joined = sources.join("\n");
    expect(joined).not.toMatch(
      /@karst\/(?:authoring(?!-surface)|author-host|local-launcher)|Docker|PGlite/u,
    );
    expect(joined).not.toMatch(/open(?:Browser|Url)|node:child_process/u);
    expect(joined).not.toMatch(
      /export (?:async )?function (?:validateProjectRoot|startControlServer|decodeProjectControlRequest|parseKarstConfiguration)/u,
    );
  });
});

describe("project command boundaries", () => {
  it("renders accepted, source-synchronized, active, and served identities distinctly", () => {
    const versionId = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const manifestDigest = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const publicationRef = `pp1_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const acceptedRevisionId = `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const acceptedRecordId = `aprr3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const head = Object.freeze({
      sessionId: "session-1",
      walEpoch: "wal-1",
      seq: 7,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const status: ProjectControlStatus = Object.freeze({
      statusRevision: PROJECT_CONTROL_STATUS_REVISION,
      project: "ready",
      data: Object.freeze({
        cleanup: Object.freeze({ plans: null, operation: null }),
        database: Object.freeze({
          kind: "pglite" as const,
          state: "configured-not-started" as const,
        }),
      }),
      configuration: Object.freeze({
        state: "current" as const,
        activeDigest: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      }),
      session: Object.freeze({ kind: "accepted", head }),
      saved: Object.freeze({
        kind: "captured",
        revision: Object.freeze({
          attachmentId: "source",
          bindingIncarnation: 1,
          generation: 3,
          contentId: "b3:source",
        }),
      }),
      acknowledgement: Object.freeze({
        kind: "present",
        acknowledgement: Object.freeze({
          attachmentId: "source",
          generation: 3,
          contentId: "b3:source",
          head,
          sourceCount: 2,
        }),
      }),
      sourceSynchronization: Object.freeze({
        kind: "synchronized",
        acceptedHead: head,
        generation: 3,
        contentId: "b3:source",
        sourceCount: 2,
      }),
      correspondence: "synchronized",
      bindingMode: "idle-hold",
      bindingPhase: "synced",
      confirmation: Object.freeze({ kind: "none" }),
      delivery: Object.freeze({ kind: "none" }),
      baselineCost: null,
      application: Object.freeze({
        kind: "active",
        acceptedRevisionId,
        acceptedRecordId,
        acceptedHead: head,
        publicationRef,
        versionId,
        lifecycleGeneration: 4,
        manifestDigest,
        endpoint: Object.freeze({ host: "127.0.0.1", port: 43121 }),
      }),
      promotion: Object.freeze({
        kind: "served",
        availability: "active",
        acceptedRevisionId,
        acceptedRecordId,
        acceptedHead: head,
        promotionCursor: Object.freeze({ epoch: "promotion-1", seq: 5 }),
        publicationRef,
        versionId,
        clientImageId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
      agent: Object.freeze({ kind: "none" }),
      diagnostics: Object.freeze([]),
    });

    expect(renderProjectStatus(status)).toEqual(
      expect.arrayContaining([
        "data: database kind=pglite state=configured-not-started",
        `configuration: current activeDigest=b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        `session: accepted sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}`,
        "saved: captured attachmentId=source bindingIncarnation=1 generation=3 contentId=b3:source",
        `source-synchronization: synchronized accepted={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} generation=3 contentId=b3:source sources=2`,
        `application: active accepted={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} publication=${publicationRef} version=${versionId} generation=4 manifest=${manifestDigest} endpoint=http://127.0.0.1:43121`,
        `promotion: served availability=active accepted={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} cursor=promotion-1:5 publication=${publicationRef} version=${versionId}`,
      ]),
    );
    expect(
      renderProjectStatus(
        Object.freeze({
          ...status,
          sourceSynchronization: Object.freeze({ kind: "not-applicable" as const }),
        }),
      ),
    ).toContain("source-synchronization: no source folder");
    const durablePrior = Object.freeze({
      ...status,
      promotion: Object.freeze({ ...status.promotion, availability: "durable-prior" as const }),
    });
    expect(renderProjectStatus(durablePrior)).toContain(
      `promotion: served availability=durable-prior (not currently admitted) accepted={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} cursor=promotion-1:5 publication=${publicationRef} version=${versionId}`,
    );
    const observedDigest = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const restartRequired = Object.freeze({
      ...status,
      configuration: Object.freeze({
        state: "restart-required" as const,
        activeDigest: status.configuration.activeDigest,
        observedDigest,
      }),
    });
    expect(renderProjectStatus(restartRequired)).toContain(
      `configuration: restart-required activeDigest=${status.configuration.activeDigest} observedDigest=${observedDigest}`,
    );
    expect(renderProjectStatus(PROJECT_FOUNDATION_STATUS)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^profile:/u)]),
    );
  });

  it("renders binding phase, exact confirmation, delivery stage, and N1A baseline cost", () => {
    const acceptedRevisionId = `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const acceptedRecordId = `aprr3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const head = Object.freeze({
      sessionId: "session-1",
      walEpoch: "wal-1",
      seq: 7,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted", head }),
      bindingMode: "filesystem-writer",
      bindingPhase: "awaiting-confirmation",
      confirmation: Object.freeze({
        kind: "required",
        patchId: "patch-1",
        candidateKey: Object.freeze({
          workspace: Object.freeze({
            attachmentId: "attachment-1",
            bindingIncarnation: 2,
            generation: 8,
            contentId: "b3:workspace",
          }),
          head,
          derivationFingerprint: "b3:derivation",
        }),
      }),
      delivery: Object.freeze({
        kind: "held",
        acceptedRevisionId,
        acceptedRecordId,
        acceptedHead: head,
        stage: "promotion-pending",
        diagnostic: Object.freeze({
          code: "KST_PROMOTION_STATE_FAILED",
          fault: "system" as const,
          message: "promotion is held",
        }),
      }),
      baselineCost: Object.freeze({
        revision: 1 as const,
        capture: Object.freeze({
          kind: "capture" as const,
          fullCapture: true as const,
          filesEnumerated: 4,
          bytesEnumerated: 400,
          filesRead: 4,
          bytesRead: 400,
          filesHashed: 4,
          bytesHashed: 400,
          operation: "capture" as const,
          durationMs: 10,
          outcome: "success" as const,
        }),
        derivation: Object.freeze({
          kind: "derivation" as const,
          fullDerivation: true as const,
          filesParsed: 3,
          filesNormalized: 3,
          filesReconciled: 4,
          durationMs: 22,
          outcome: "held" as const,
        }),
      }),
    });
    expect(renderProjectStatus(status)).toEqual(
      expect.arrayContaining([
        "binding-phase: awaiting-confirmation",
        `confirmation: required patchId=patch-1 candidate={workspace={attachmentId=attachment-1 bindingIncarnation=2 generation=8 contentId=b3:workspace} head={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} derivationFingerprint=b3:derivation}`,
        `delivery: held stage=promotion-pending accepted={sessionId=session-1 epoch=wal-1 seq=7 projectId=${head.projectId}} diagnostic=KST_PROMOTION_STATE_FAILED promotion is held`,
        "baseline-cost: capture fullCapture=true operation=capture filesEnumerated=4 bytesEnumerated=400 filesRead=4 bytesRead=400 filesHashed=4 bytesHashed=400 durationMs=10 outcome=success",
        "baseline-cost: derivation fullDerivation=true filesParsed=3 filesNormalized=3 filesReconciled=4 durationMs=22 outcome=held",
      ]),
    );
  });

  /**
   * The one real-service journey of the activity output: the emitters are the real delivery
   * port, the renderer is the real one, and the log is the real file. Everything else about the
   * activity output is proved against a fake bus in `dev-output.test.ts`.
   *
   * The revision is landed by saving a workspace module while `dev` runs. That save is an
   * accepted revision like any other (the workspace coordinator's `onAccepted` calls the
   * same delivery port as an agent mutation), and it needs no agent attachment or MCP session.
   */
  it(
    "prints and logs the accepted and serving lines of a revision landed while dev runs",
    {
      timeout: 240_000,
    },
    async () => {
      const root = await projectWithApp();
      const output: string[] = [];
      const errors: string[] = [];
      let resolveShutdown: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        resolveShutdown = resolve;
      });
      // `dev` blocks until the landed revision is served; the budget only decides how the case fails.
      const budget = setTimeout(() => resolveShutdown(), 200_000);
      let saved: Promise<void> | undefined;
      let served = 0;
      const observe = (line: string): void => {
        output.push(line);
        // `control:` is the last startup line, so the service is running when the save lands.
        if (saved === undefined && line.startsWith("control: ")) {
          saved = writeFile(join(root, "src/app.tsx"), SUCCESSOR_APP, "utf8");
        }
        if (!SERVING_LINE.test(line)) return;
        served += 1;
        // The first serving is the opening bootstrap; the second is the revision the save landed.
        if (served >= 2) resolveShutdown();
      };
      try {
        // A reserved port, not the default 3000 that other lane files bind.
        expect(
          await runStartCli(
            ["--port", String(await reserveLoopbackPort())],
            commandDependencies(root, output, errors, {
              io: { out: observe, error: (message) => errors.push(message) },
              waitForShutdown: () => ({ wait, cancel: () => resolveShutdown() }),
              // Pinned off, so the asserted stdout bytes do not depend on the environment's colour rules.
              activityOutput: { colors: createColors(false) },
            }),
          ),
        ).toBe(0);
      } finally {
        clearTimeout(budget);
        await saved;
      }
      const printed = output.join("\n");
      expect(errors).toEqual([]);
      // oxlint-disable-next-line eslint/no-control-regex -- matches an ANSI escape sequence
      expect(printed).not.toMatch(/\u001B\[/u);
      // A healthy bootstrap and save are not workspace problems.
      expect(printed).not.toMatch(/workspace save/u);

      const servingLines = output.filter((line) => SERVING_LINE.test(line));
      expect(servingLines, printed).toHaveLength(2);
      const landed =
        /^\d{2}:\d{2}:\d{2} ✓ revision (\d+) serving \((?:\d+ms|[\d.]+s|[\d.]+min)\)$/u.exec(
          servingLines[1]!,
        );
      expect(landed, printed).not.toBeNull();
      const revision = Number(landed![1]);
      // The save landed a revision of its own; the first serving is the opening bootstrap's.
      expect(revision, printed).toBeGreaterThan(Number(SERVING_LINE.exec(servingLines[0]!)![1]));
      expect(output, printed).toContainEqual(
        expect.stringMatching(
          new RegExp(`^\\d{2}:\\d{2}:\\d{2} ○ revision ${revision} accepted \\([0-9a-f]+\\)$`, "u"),
        ),
      );

      const log = (await readFile(join(root, ".karst/logs/activity.log"), "utf8")).split("\n");
      expect(log[0]).toMatch(/^==== karst start started pid=\d+ version=\S+ ====$/u);
      const accepted = log.findIndex((line) =>
        new RegExp(
          `^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2} ○ revision ${revision} accepted \\([0-9a-f]+\\) ` +
            '\\{"record":"aprr3_b3:[0-9a-f]+","revisionId":"apr2_b3:[0-9a-f]+"\\}$',
          "u",
        ).test(line),
      );
      const serving = log.findIndex((line) =>
        new RegExp(
          `^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2} ✓ revision ${revision} serving ` +
            '\\((?:\\d+ms|[\\d.]+s|[\\d.]+min)\\) \\{"record":"aprr3_b3:[0-9a-f]+",.*\\}$',
          "u",
        ).test(line),
      );
      expect(accepted, log.join("\n")).toBeGreaterThan(0);
      expect(serving, log.join("\n")).toBeGreaterThan(accepted);
      // The log records every event, so a release served twice shows here though the terminal
      // prints `serving` once: the opening revision is served and broadcast once, not again by
      // startup recovery.
      const servedRevisions = log.flatMap(
        (line) => /^\S+ \S+ ✓ revision (\d+) serving\b/u.exec(line)?.[1] ?? [],
      );
      expect(servedRevisions, log.join("\n")).toHaveLength(2);
      expect(new Set(servedRevisions).size, log.join("\n")).toBe(2);
      expect(
        log.filter((line) => line.includes(" browser release broadcast ")),
        log.join("\n"),
      ).toHaveLength(2);
    },
  );

  it("passes --host and --port in either order to the project service without starting defaults", async () => {
    const root = await project();
    const inputs: unknown[] = [];
    const dependencies = commandDependencies(root, [], [], {
      startProjectService: async (_project, input) => {
        // The activity bus is created by `runStartCli` and passed in on every start.
        expect(input.startReported).toBeInstanceOf(Promise);
        expect(input.activity).toMatchObject({
          emit: expect.any(Function),
          subscribe: expect.any(Function),
        });
        const {
          activity: _activity,
          lifecycle: _lifecycle,
          writeTerminal: _writeTerminal,
          startReported: _startReported,
          ...invocation
        } = input;
        inputs.push(invocation);
        throw new Error("stop after recording the invocation input");
      },
    });
    await runStartCli(["--host", "0.0.0.0", "--port", "3100"], dependencies);
    await runStartCli(["--port", "3100", "--host", "0.0.0.0"], dependencies);
    await runStartCli([], dependencies);
    expect(inputs).toEqual([
      { browserPort: 3100, browserHost: "0.0.0.0" },
      { browserPort: 3100, browserHost: "0.0.0.0" },
      {},
    ]);
  });

  it.each([
    ["missing value", ["--port"]],
    ["fraction", ["--port", "3000.0"]],
    ["plus spelling", ["--port", "+3000"]],
    ["unknown flag", ["--browser-port", "3000"]],
    ["extra token", ["--port", "3000", "extra"]],
    ["repeated port", ["--port", "3000", "--port", "3001"]],
    ["host missing value", ["--host"]],
    ["host name", ["--host", "localhost"]],
    ["IPv6 host", ["--host", "::"]],
  ])("refuses %s as usage without starting", async (_label, args) => {
    const root = await project();
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runStartCli(args, commandDependencies(root, output, errors))).toBe(2);
    expect(errors).toEqual([
      "usage: karst start [--port <port>] [--host <ipv4-address>] [--reset]",
    ]);
    expect(output).toEqual([]);
  });

  it(
    "delegates port range and exact collision diagnostics to the endpoint authority",
    { timeout: 30_000 },
    async () => {
      const root = await project();
      const output: string[] = [];
      const errors: string[] = [];
      const dependencies = commandDependencies(root, output, errors);
      expect(await runStartCli(["--port", "0"], dependencies)).toBe(1);
      expect(errors.at(-1)).toMatch(/^KST_BROWSER_PORT_UNAVAILABLE:.*invalid-port/u);

      const listener = createServer();
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const address = listener.address();
      if (address === null || typeof address === "string")
        throw new Error("test port allocation failed");
      try {
        expect(await runStartCli(["--port", String(address.port)], dependencies)).toBe(1);
        expect(errors.at(-1)).toMatch(/^KST_BROWSER_PORT_UNAVAILABLE:.*address-in-use/u);
        expect(output).toEqual([]);
      } finally {
        await new Promise<void>((resolve) => listener.close(() => resolve()));
      }
    },
  );

  it("maps usage to exit 2 and coded root refusal to exit 1 without throwing", async () => {
    const root = await tempRoot();
    const output: string[] = [];
    const errors: string[] = [];
    const dependencies = commandDependencies(root, output, errors);
    expect(await runInspectCli(["unexpected"], dependencies)).toBe(2);
    expect(errors.at(-1)).toBe("usage: karst inspect");
    expect(await runInspectCli([], dependencies)).toBe(1);
    expect(errors.at(-1)).toMatch(/^KST_PROJECT_ROOT_MISSING:/u);
    expect(output).toEqual([]);
  });

  it("reports stopped inspect without creating .karst", async () => {
    const root = await project();
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runInspectCli([], commandDependencies(root, output, errors))).toBe(0);
    expect(output[0]).toBe("service: stopped");
    expect(errors).toEqual([]);
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns the coded configuration error for a stopped invalid inspect", async () => {
    const root = await project({ data: { database: { kind: "postgres" } }, agent: CONFIG.agent });
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runInspectCli([], commandDependencies(root, output, errors))).toBe(1);
    expect(output).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_CONFIGURATION_INVALID:.*unsupported-data-kind/u);
    expect(errors.at(-1)).toContain("repair=fix-karst-configuration");
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reaches a live inspect socket without accepting invalid saved configuration", async () => {
    const root = await project();
    const found = await validated(root);
    const server = await startControlServer(found, {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "aaaaaaaa",
    });
    try {
      await writeFile(join(root, "karst.config.json"), "{", "utf8");
      const output: string[] = [];
      const errors: string[] = [];
      expect(await runInspectCli([], commandDependencies(root, output, errors))).toBe(0);
      expect(output[0]).toBe("service: running");
      expect(errors).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("reaches a live inspect socket when the saved marker is missing", async () => {
    const root = await project();
    const found = await validated(root);
    const server = await startControlServer(found, {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "aaaaaaaa",
    });
    try {
      await unlink(join(root, "karst.config.json"));
      const output: string[] = [];
      const errors: string[] = [];
      expect(await runInspectCli([], commandDependencies(root, output, errors))).toBe(0);
      expect(output[0]).toBe("service: running");
      expect(errors).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("refuses a .karst symlink into a foreign live inspect socket before connecting", async () => {
    const foreign = await project();
    const found = await validated(foreign);
    const server = await startControlServer(found, {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "aaaaaaaa",
    });
    try {
      const local = await project();
      await symlink(join(foreign, ".karst"), join(local, ".karst"), "dir");
      const counted = countingTransport();
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runInspectCli(
          [],
          commandDependencies(local, output, errors, {
            controlChannel: counted.transport,
          }),
        ),
      ).toBe(1);
      expect(counted.connections).toEqual([]);
      expect(output).toEqual([]);
      expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*directory-unavailable/u);
    } finally {
      await server.close();
    }
  });

  it("refuses a control.sock symlink into a foreign live inspect socket before connecting", async () => {
    const foreign = await project();
    const found = await validated(foreign);
    const server = await startControlServer(found, {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "aaaaaaaa",
    });
    try {
      const local = await project();
      await mkdir(join(local, ".karst/sockets"), { recursive: true });
      await symlink(found.controlSocketPath, join(local, ".karst/sockets/control.sock"));
      const counted = countingTransport();
      const output: string[] = [];
      const errors: string[] = [];
      expect(
        await runInspectCli(
          [],
          commandDependencies(local, output, errors, {
            controlChannel: counted.transport,
          }),
        ),
      ).toBe(1);
      expect(counted.connections).toEqual([]);
      expect(output).toEqual([]);
      expect(errors.at(-1)).toMatch(/^KST_CONTROL_SOCKET_UNAVAILABLE:.*occupied-path/u);
    } finally {
      await server.close();
    }
  });

  it("does not create .karst when dev refuses invalid configuration", async () => {
    const root = await project({ format: 1, runtimeProfile: "pglite" });
    const output: string[] = [];
    const errors: string[] = [];
    expect(await runStartCli([], commandDependencies(root, output, errors))).toBe(1);
    expect(output).toEqual([]);
    expect(errors.at(-1)).toMatch(/^KST_CONFIGURATION_INVALID:/u);
    await expect(lstat(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it(
    "leaves no false service claim when command startup is refused",
    { timeout: 30_000 },
    async () => {
      const root = await project();
      const found = await validated(root);
      await mkdir(found.socketsDirectory, { recursive: true });
      await writeFile(found.controlSocketPath, "operator file", "utf8");
      const output: string[] = [];
      const errors: string[] = [];

      expect(await runStartCli([], commandDependencies(root, output, errors))).toBe(1);
      expect(output).toEqual([]);
      expect(errors).toEqual([
        expect.stringMatching(
          /^KST_CONTROL_SOCKET_UNAVAILABLE:.*repair=resolve-project-control-socket/u,
        ),
      ]);
      expect(await readFile(found.controlSocketPath, "utf8")).toBe("operator file");
    },
  );

  it(
    "ends the process after a failed start that left a listener open",
    { timeout: 30_000 },
    async () => {
      // A rollback that fails keeps the mutation lease, and its listeners hold the event loop open.
      const root = await project();
      const commandsUrl = new URL("../src/project/commands.ts", import.meta.url).href;
      const program = [
        'import { createServer } from "node:net";',
        `import { runStartCli, nodeProjectCommandDependencies } from ${JSON.stringify(commandsUrl)};`,
        `process.exitCode = await runStartCli(${JSON.stringify(["--port", String(await reserveLoopbackPort())])}, {`,
        "  ...nodeProjectCommandDependencies(),",
        "  startProjectService: async () => {",
        '    await new Promise((resolve) => createServer().listen(0, "127.0.0.1", resolve));',
        '    throw new Error("open and rollback both failed");',
        "  },",
        "});",
      ].join("\n");
      const child = spawn(
        process.execPath,
        ["--import", require.resolve("tsx"), "--input-type=module", "--eval", program],
        { cwd: root, stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      const hung = setTimeout(() => child.kill("SIGKILL"), 20_000);
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
        (resolve) => {
          child.once("exit", (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
        },
      );
      clearTimeout(hung);
      expect({ code, signal }).toEqual({ code: 1, signal: null });
      expect(stderr).toContain("open and rollback both failed");
    },
  );

  it("routes inspect through the lazy top-level dispatcher", { timeout: 20_000 }, async () => {
    const root = await project();
    const binUrl = new URL("../src/bin.ts", import.meta.url).href;
    const program = `import { runCli } from ${JSON.stringify(binUrl)}; process.exitCode = await runCli(["inspect"]);`;
    const child = spawn(
      process.execPath,
      ["--import", require.resolve("tsx"), "--input-type=module", "--eval", program],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    const [code, signal] = await once(child, "exit");

    expect({ code, signal }).toEqual({ code: 0, signal: null });
    expect(Buffer.concat(stdout).toString("utf8")).toContain("service: stopped");
    expect(processStderr(Buffer.concat(stderr).toString("utf8"))).toBe("");
  });

  /**
   * A real foreground `karst start` on one exact --port token: it prints its watching summary and
   * URL, survives a SIGKILL/restart with stale control and agent sockets, and on SIGTERM removes
   * its control socket and mutation claim. A reserved port
   * keeps it off the default port 3000, which other lane files bind; `project-endpoints.test.ts`
   * owns the default-port proof.
   */
  it(
    "restarts foreground dev after SIGKILL without deleting coordination state (#943), then cleans up after SIGTERM",
    { timeout: 120_000 },
    async () => {
      const root = await project();
      const port = await reserveLoopbackPort();
      const commandsUrl = new URL("../src/project/commands.ts", import.meta.url).href;
      const fixtureUrl = new URL(
        "../../project-service/test/project-dependencies-fixture.ts",
        import.meta.url,
      ).href;
      const serviceUrl = new URL(
        "../../project-service/src/node-project-service.ts",
        import.meta.url,
      ).href;
      const program = [
        `import { runStartCli, nodeProjectCommandDependencies } from ${JSON.stringify(commandsUrl)};`,
        `import { startNodeProjectService } from ${JSON.stringify(serviceUrl)};`,
        `import { installTestDependencies, installTestReleasePackages, TEST_NODE_PROJECT_SERVICE_DEPENDENCIES } from ${JSON.stringify(fixtureUrl)};`,
        "const dependencies = nodeProjectCommandDependencies();",
        `process.exitCode = await runStartCli(${JSON.stringify(["--port", String(port)])}, { ...dependencies, startProjectService: async (project, input) => {`,
        "  await installTestReleasePackages(project.root);",
        "  const installed = await installTestDependencies(project.root);",
        "  return startNodeProjectService(project, input, {",
        "    projectDependencies: installed,",
        "    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,",
        "    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,",
        "    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,",
        "    localProcessReadinessTimeoutMs: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,",
        "  });",
        "} });",
      ].join("\n");
      const launch = () =>
        spawn(
          process.execPath,
          ["--import", require.resolve("tsx"), "--input-type=module", "--eval", program],
          { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
        );
      let child = launch();
      const orphanedPrivateDirectories: string[] = [];
      let stdout = "";
      let stderr = "";
      const ready = async () => {
        stdout = "";
        stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error(`dev readiness timed out: ${stderr}`)),
            30_000,
          );
          const inspect = (): void => {
            if (!stdout.includes("service: running")) return;
            clearTimeout(timeout);
            child.stdout.off("data", inspect);
            resolve();
          };
          child.stdout.on("data", inspect);
          child.once("exit", (code, signal) => {
            clearTimeout(timeout);
            reject(
              new Error(
                `start exited before readiness: code=${code} signal=${signal} stderr=${stderr}`,
              ),
            );
          });
        });
      };
      try {
        await ready();
        const found = await validated(root);
        const control = await lstat(found.controlSocketPath);
        const agentPath = join(found.socketsDirectory, "agent.sock");
        const agent = await lstat(agentPath);
        for (const name of await readdir(found.socketsDirectory)) {
          if (!/^\.[ca][0-9a-f]{8}$/u.test(name)) continue;
          const directory = join(found.socketsDirectory, name);
          const backing = await lstat(join(directory, "s"));
          if (
            backing.dev === control.dev &&
            (backing.ino === control.ino || backing.ino === agent.ino)
          ) {
            orphanedPrivateDirectories.push(directory);
          }
        }
        const marker = join(root, ".karst", "restart-marker");
        await writeFile(marker, "preserved");
        // A second foreground owner must leave both live endpoints intact.
        const refused: string[] = [];
        expect(
          await runStartCli(["--port", String(port)], commandDependencies(root, [], refused)),
        ).toBe(1);
        expect(refused.join("\n")).toMatch(/KST_MUTATION_LEASE_UNAVAILABLE.*held/u);
        expect((await lstat(found.controlSocketPath)).ino).toBe(control.ino);
        expect((await lstat(agentPath)).ino).toBe(agent.ino);
        const killed = once(child, "exit");
        expect(child.kill("SIGKILL")).toBe(true);
        expect(await killed).toEqual([null, "SIGKILL"]);
        expect((await lstat(found.controlSocketPath)).ino).toBe(control.ino);
        expect((await lstat(agentPath)).ino).toBe(agent.ino);
        // No .karst cleanup between launches: production startup owns stale recovery.
        child = launch();
        await ready();
        expect(await readFile(marker, "utf8")).toBe("preserved");
        expect((await lstat(found.controlSocketPath)).ino).not.toBe(control.ino);
        expect((await lstat(agentPath)).ino).not.toBe(agent.ino);
        // The new owner's publication removed the killed owner's stale private directories.
        expect(orphanedPrivateDirectories).toHaveLength(2);
        for (const directory of orphanedPrivateDirectories)
          await expect(lstat(directory)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(inspectControlServer(found, nodeDuplexChannel)).resolves.toMatchObject({
          service: "running",
        });
        expect((await lstat(join(root, ".karst/claims/mutation.sock"))).isSocket()).toBe(true);
        await expect(lstat(join(root, ".karst/state/session/session.wal"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(
          lstat(join(root, ".karst/state/session/opening-checkpoint.json")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(child.kill("SIGTERM")).toBe(true);
        const [code, signal] = await once(child, "exit");
        expect({ code, signal }).toEqual({ code: 0, signal: null });
        const output = stdout.split("\n").filter((line) => line.length > 0);
        expect(output).toEqual(
          expect.arrayContaining([
            "service: running",
            `browser: http://127.0.0.1:${port}/`,
            "revision: needs-bootstrap",
            "application: inactive (absent)",
            "database: pglite configured-not-started",
            "agent: none",
            "details: karst inspect",
            `control: ${join(root, ".karst/sockets/control.sock")}`,
          ]),
        );
        // The complete status belongs to `karst inspect`; dev prints only the watching summary.
        expect(
          output.some((line) => /^(?:configuration|saved|promotion|baseline-cost): /u.test(line)),
        ).toBe(false);
        await expect(lstat(join(root, ".karst/sockets/control.sock"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(lstat(join(root, ".karst/claims/mutation.sock"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(processStderr(stderr)).toBe("");
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill("SIGKILL");
          await exited;
        }
        // A directory left by a failure before the restart is unlocked for the fixture's removal.
        for (const directory of orphanedPrivateDirectories)
          await chmod(directory, 0o700).catch(() => undefined);
      }
    },
  );
});
