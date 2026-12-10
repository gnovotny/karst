import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCoreAuthoringSurfaceDefinition } from "@karst/authoring-surface/agent-protocol-core";
import { projectionFor } from "@karst/authoring-surface/final-authoring-surface";
import { createMcpServerForSurface } from "@karst/authoring-surface/mcp-server-for-surface";
import {
  PROJECT_FOUNDATION_STATUS,
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  startControlServer,
  validateProjectRoot,
} from "@karst/project-service";
import {
  createProjectDatabaseCleanup,
  ROW_HOLD_PREVIEW_MAX_BYTES,
  type ProjectDatabaseCleanupContext,
  type ProjectDatabaseCleanupHold,
} from "../../project-service/src/project-database-cleanup.js";
import { runDatabaseCleanupCli } from "../src/project/database-cleanup-command.js";
import { runConfirmCli } from "../src/project/confirm-command.js";
import { requestDatabaseCleanupControl } from "../src/project/control-client.js";
import type { ProjectCommandDependencies } from "../src/project/command-common.js";
import { nodeDuplexChannel } from "@karst/os/node";

describe("database cleanup command and human confirmation", () => {
  it("shares one held operation, shows queued progress without full inspection, and confirms once", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-cleanup-cli-"));
    let server: Awaited<ReturnType<typeof startControlServer>> | undefined;
    let mcpServer: ReturnType<typeof createMcpServerForSurface> | undefined;
    const client = new Client({ name: "cleanup-confirmation-test", version: "0.0.0" });
    let release!: () => void;
    const lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    try {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch"] },
        }),
      );
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      let hold: ProjectDatabaseCleanupHold | null = null;
      let completed = false;
      let deletions = 0;
      const plan = {
        revision: 1 as const,
        cleanupId: "delete-note",
        entity: "Task",
        scope: "columns" as const,
        columns: [{ field: "note", physical: "note" }],
      };
      const owner = createProjectDatabaseCleanup({
        store: {
          read: async () => hold,
          replace: async (value) => {
            hold = value;
          },
        },
        withCurrentDatabase: async (operation) =>
          operation({
            acceptedHead: {
              sessionId: "cleanup-session",
              walEpoch: "cleanup-epoch",
              seq: 0,
              projectId: `npr2_b3:${"0".repeat(32)}`,
            },
            basis: {
              projectRoot: root,
              database: { kind: "pglite", identity: "db" },
              acceptedRevisionId: "revision-b",
              acceptedRecordId: "record-b",
              activeVersionId: "version-b",
              activeManifestDigest: "manifest-b",
              workspaceRevision: "workspace-b",
            },
            blockingRevisions: () => [],
            drained: true,
            database: {
              dropRemoved: async () => ({ entities: [], columns: [], kept: [] }),
              pendingRemoved: async () => [],
              list: async () => (completed ? [] : [plan]),
              inspect: async (id) => (id === plan.cleanupId && !completed ? plan : null),
              completed: async () => completed,
              planRows: async () => {
                throw new Error("no row plans in this case");
              },
              cleanup: async () => {
                entered();
                await lock;
                deletions += 1;
                completed = true;
                return "completed" as const;
              },
            },
          }),
      });
      server = await startControlServer(
        project,
        {
          fs: nodeControlFileSystem,
          channel: nodeDuplexChannel,
          randomToken: () => "a".repeat(32),
        },
        {
          status: async () => {
            if (owner.status().operation?.outcome === "waiting")
              throw new Error("full inspection must not block cleanup progress");
            return {
              ...PROJECT_FOUNDATION_STATUS,
              data: { ...PROJECT_FOUNDATION_STATUS.data, cleanup: owner.status() },
            };
          },
          requestDatabaseCleanup: owner.request,
          inspectDatabaseCleanup: owner.status,
          confirm: async (request) => {
            if (request.kind !== "database-cleanup") throw new Error("wrong confirmation owner");
            return { kind: "database-cleanup", result: await owner.confirm(request.operationId) };
          },
        },
      );
      const output: string[] = [];
      const errors: string[] = [];
      const dependencies: ProjectCommandDependencies = {
        cwd: root,
        projectFs: nodeProjectRootFileSystem,
        controlChannel: nodeDuplexChannel,
        io: {
          out: (value) => {
            output.push(value);
          },
          error: (value) => {
            errors.push(value);
          },
        },
        waitForShutdown: () => {
          throw new Error("CLI must not start a runtime");
        },
        startProjectService: async () => {
          throw new Error("CLI must not start a runtime");
        },
      };
      const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
        cleanupDatabase: (cleanupId) =>
          requestDatabaseCleanupControl(project, nodeDuplexChannel, cleanupId),
      });
      mcpServer = createMcpServerForSurface(surface);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);
      let invocation = 0;
      const requestFromAgent = async (
        args: Record<string, unknown> = { cleanupId: "delete-note" },
      ) => {
        const result = await client.callTool({
          name: "cleanup_database",
          arguments: args,
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`,
            },
          },
        });
        const content = result.content;
        if (!Array.isArray(content) || content[0]?.type !== "text") {
          throw new Error("cleanup tool returned no textual result");
        }
        return result.structuredContent ?? (JSON.parse(content[0].text) as unknown);
      };
      const agentHeld = await requestFromAgent();
      const held = owner.status().operation!;
      expect(agentHeld).toEqual(held);
      expect(held.outcome).toBe("confirmation-required");
      expect(await requestFromAgent({ cleanupId: "delete-note", confirmed: true })).toMatchObject({
        outcome: "refused",
      });
      expect(deletions).toBe(0);
      expect(await runDatabaseCleanupCli(["cleanup", "delete-note", "--yes"], dependencies)).toBe(
        2,
      );
      errors.length = 0;
      expect(await runDatabaseCleanupCli(["cleanup", "delete-note"], dependencies)).toBe(0);
      expect(output).toContain(`To confirm: karst confirm ${held.operationId}`);
      expect(output).toContain("delete: note physical=note");
      expect(deletions).toBe(0);
      expect(await requestFromAgent()).toEqual(held);
      const confirmation = runConfirmCli([held.operationId!], dependencies);
      await waiting;
      expect(await runDatabaseCleanupCli(["cleanup"], dependencies)).toBe(0);
      expect(output).toContain("database-cleanup: waiting");
      expect(await requestFromAgent()).toMatchObject({
        outcome: "waiting",
        operationId: held.operationId,
      });
      expect(await runDatabaseCleanupCli(["cleanup", "delete-note"], dependencies)).toBe(0);
      release();
      expect(await confirmation).toBe(0);
      expect(output).toContain("database-cleanup: completed");
      expect(await requestFromAgent()).toEqual(owner.status().operation);
      expect(owner.status().operation).toMatchObject({
        outcome: "completed",
        operationId: held.operationId,
      });
      expect(await runConfirmCli([held.operationId!], dependencies)).toBe(0);
      expect(deletions).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      release();
      await client.close();
      await mcpServer?.close();
      await server?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["row-remove", "row-update"] as const)(
    "shows a %s plan's rows and confirms one whose preview is at the 24,000-byte cap",
    async (scope) => {
      const root = await mkdtemp(join(tmpdir(), "karst-row-remove-cli-"));
      let server: Awaited<ReturnType<typeof startControlServer>> | undefined;
      try {
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["patch"] },
          }),
        );
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        const basis: ProjectDatabaseCleanupContext["basis"] = {
          projectRoot: root,
          database: { kind: "pglite", identity: "db" },
          acceptedRevisionId: "revision-b",
          acceptedRecordId: "record-b",
          activeVersionId: "version-b",
          activeManifestDigest: "manifest-b",
          workspaceRevision: "workspace-b",
        };
        const warning =
          scope === "row-remove"
            ? "Permanently deletes these rows. Undo and restore do not bring them back."
            : "Permanently overwrites these values. Undo and restore do not bring them back.";
        const id = (n: number) => `00000000-0000-8000-8000-${n.toString().padStart(12, "0")}`;
        /** Rows of 1,000-character notes, the last padded so the encoded preview is `bytes` long. */
        const planOf = (bytes: number) => {
          const values = Array.from({ length: 21 }, (_, n) => ({
            note: "n".repeat(1_000),
            total: n,
          }));
          const cut = (n: number) => (n === 0 ? [{ field: "note", bytes: 2_000 }] : []);
          const plan =
            scope === "row-remove"
              ? {
                  revision: 1 as const,
                  cleanupId: "rows-cleanup-id",
                  entity: "orders",
                  scope,
                  columns: [] as [],
                  collection: "orders",
                  rows: values.map((cells, n) => ({ id: id(n), cells, cut: cut(n) })),
                  labels: { fields: {}, references: {} },
                  rowsDigest: "rows-digest",
                }
              : {
                  revision: 1 as const,
                  cleanupId: "rows-cleanup-id",
                  entity: "orders",
                  scope,
                  columns: [] as [],
                  collection: "orders",
                  after: { note: "short", total: 0 },
                  rows: values.map((before, n) => ({
                    id: id(n),
                    label: `order ${n}`,
                    before,
                    stamped: {},
                    cut: cut(n),
                  })),
                  labels: { fields: {}, references: {} },
                  rowsDigest: "rows-digest",
                  resultDigest: "result-digest",
                };
          const size = () =>
            Buffer.byteLength(
              JSON.stringify({ ...basis, plan, blockingRevisions: [], dataLossWarning: warning }),
            );
          values.at(-1)!.note = "n".repeat(1_000 + bytes - size());
          expect(size()).toBe(bytes);
          return plan;
        };
        let plan = planOf(ROW_HOLD_PREVIEW_MAX_BYTES + 1);
        let removed = false;
        let hold: ProjectDatabaseCleanupHold | null = null;
        const owner = createProjectDatabaseCleanup({
          store: {
            read: async () => hold,
            replace: async (value) => {
              hold = value;
            },
          },
          withCurrentDatabase: async (operation) =>
            operation({
              acceptedHead: {
                sessionId: "cleanup-session",
                walEpoch: "cleanup-epoch",
                seq: 0,
                projectId: `npr2_b3:${"0".repeat(32)}`,
              },
              basis,
              blockingRevisions: () => [],
              drained: true,
              database: {
                dropRemoved: async () => ({ entities: [], columns: [], kept: [] }),
                pendingRemoved: async () => [],
                list: async () => [],
                inspect: async (_, held) => (removed ? null : (held ?? null)),
                completed: async () => removed,
                planRows: async () => ({ plan, notices: [] }),
                cleanup: async () => {
                  removed = true;
                  return "completed" as const;
                },
              },
            }),
        });
        server = await startControlServer(
          project,
          {
            fs: nodeControlFileSystem,
            channel: nodeDuplexChannel,
            randomToken: () => "a".repeat(32),
          },
          {
            status: async () => ({
              ...PROJECT_FOUNDATION_STATUS,
              data: { ...PROJECT_FOUNDATION_STATUS.data, cleanup: owner.status() },
            }),
            inspectDatabaseCleanup: owner.status,
            confirm: async (request) => {
              if (request.kind !== "database-cleanup") throw new Error("wrong confirmation owner");
              return { kind: "database-cleanup", result: await owner.confirm(request.operationId) };
            },
          },
        );
        const output: string[] = [];
        const errors: string[] = [];
        const dependencies: ProjectCommandDependencies = {
          cwd: root,
          projectFs: nodeProjectRootFileSystem,
          controlChannel: nodeDuplexChannel,
          io: {
            out: (value) => {
              output.push(value);
            },
            error: (value) => {
              errors.push(value);
            },
          },
          waitForShutdown: () => {
            throw new Error("CLI must not start a runtime");
          },
          startProjectService: async () => {
            throw new Error("CLI must not start a runtime");
          },
        };
        const surface = createCoreAuthoringSurfaceDefinition(
          projectionFor(undefined),
        ).createSurface({
          dataRemove: owner.requestRowRemove,
          dataUpdate: owner.requestRowUpdate,
        });
        const tool = scope === "row-remove" ? "data_remove" : "data_update";
        const context = {
          revision: 1 as const,
          invocationId: `ati1_b3:${"b".repeat(32)}` as const,
          transport: "program-direct" as const,
        };
        const request = {
          collection: "orders",
          where: { status: { equals: "open" } },
          ...(scope === "row-update" ? { data: { note: "short", total: 0 } } : {}),
        };

        // One byte past the cap refuses, naming its size, and holds nothing.
        expect(await surface.call(tool, request, context)).toMatchObject({
          outcome: "refused",
          operationId: null,
          preview: null,
          diagnostics: [
            {
              code: "KST_DATA_CHANGE_REFUSED",
              message: expect.stringContaining(
                `is ${ROW_HOLD_PREVIEW_MAX_BYTES + 1} bytes; the limit is ${ROW_HOLD_PREVIEW_MAX_BYTES}`,
              ),
            },
          ],
        });
        expect(owner.status().operation).toBeNull();

        plan = planOf(ROW_HOLD_PREVIEW_MAX_BYTES);
        const held = (await surface.call(tool, request, context)) as {
          outcome: string;
          operationId: string;
        };
        expect(held).toMatchObject({ outcome: "confirmation-required", preview: { plan } });
        expect(await runDatabaseCleanupCli(["cleanup"], dependencies)).toBe(0);
        expect(output).toEqual(
          expect.arrayContaining([
            `operation: ${held.operationId}`,
            `plan: rows-cleanup-id entity=orders scope=${scope}`,
            "collection: orders rows=21",
            ...(scope === "row-remove"
              ? [
                  `delete: row ${id(1)} {"note":"${"n".repeat(1_000)}","total":1}`,
                  "  shortened: note shows its head; 2000 bytes whole",
                ]
              : [
                  `change: row ${id(1)} "order 1"`,
                  `  note: "${"n".repeat(1_000)}" -> "short"`,
                  "  total: 1 -> 0",
                  "  shortened: note before shows its head; 2000 bytes whole",
                ]),
            warning,
            `To confirm: karst confirm ${held.operationId}`,
          ]),
        );
        expect(removed).toBe(false);

        // The confirm reply carries the preview in its outcome and again in its status.
        output.length = 0;
        expect(await runConfirmCli([held.operationId], dependencies)).toBe(0);
        expect(output).toContain("database-cleanup: completed");
        expect(removed).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await server?.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("routes a dependency change id to the dependency confirmation and exits by outcome", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-dependency-confirm-cli-"));
    let server: Awaited<ReturnType<typeof startControlServer>> | undefined;
    try {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch"] },
        }),
      );
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const changeId = `dep1_b3:${"c".repeat(32)}`;
      const base = {
        revision: 2 as const,
        changeId,
        origin: "add" as const,
        dependencyIdentity: null,
        acceptedRevisionId: null,
        changed: [],
        newPackages: [],
        warnings: [],
        diagnostics: [],
      };
      const warning = {
        code: "KST_INSTALL_SCRIPT_SKIPPED",
        fault: "user" as const,
        message: "peer range",
      };
      const results = [
        {
          ...base,
          outcome: "accepted" as const,
          dependencyIdentity: "dpi1_b3:x",
          acceptedRevisionId: "apr2_b3:y",
          changed: [{ name: "left-pad", from: null, to: "1.3.0" }],
          warnings: [warning],
        },
        {
          ...base,
          outcome: "refused" as const,
          diagnostics: [
            { code: "KST_PEER_CONFLICT", fault: "user" as const, message: "install failed" },
          ],
        },
      ];
      const seen: unknown[] = [];
      server = await startControlServer(
        project,
        {
          fs: nodeControlFileSystem,
          channel: nodeDuplexChannel,
          randomToken: () => "a".repeat(32),
        },
        {
          status: async () => PROJECT_FOUNDATION_STATUS,
          confirm: async (request) => {
            seen.push(request);
            return { kind: "dependency-change", result: results[seen.length - 1]! };
          },
        },
      );
      const output: string[] = [];
      const dependencies: ProjectCommandDependencies = {
        cwd: root,
        projectFs: nodeProjectRootFileSystem,
        controlChannel: nodeDuplexChannel,
        io: {
          out: (value) => {
            output.push(value);
          },
          error: () => {},
        },
        waitForShutdown: () => {
          throw new Error("CLI must not start a runtime");
        },
        startProjectService: async () => {
          throw new Error("CLI must not start a runtime");
        },
      };
      expect(await runConfirmCli([changeId], dependencies)).toBe(0);
      expect(output).toEqual([
        "confirmation: dependency-change",
        `dependency-change: accepted changeId=${changeId}`,
        "dependencyIdentity=dpi1_b3:x",
        "changed: left-pad none -> 1.3.0",
        "KST_INSTALL_SCRIPT_SKIPPED peer range",
      ]);
      output.length = 0;
      expect(await runConfirmCli([changeId], dependencies)).toBe(1);
      expect(output).toContain(`dependency-change: refused changeId=${changeId}`);
      expect(output).toContain("KST_PEER_CONFLICT install failed");
      expect(seen).toEqual(Array(2).fill({ kind: "dependency-change", operationId: changeId }));
    } finally {
      await server?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
