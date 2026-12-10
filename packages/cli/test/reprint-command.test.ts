import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCoreAuthoringSurfaceDefinition } from "@karst/authoring-surface/agent-protocol-core";
import { projectionFor } from "@karst/authoring-surface/final-authoring-surface";
import { createMcpServerForSurface } from "@karst/authoring-surface/mcp-server-for-surface";
import type { ReprintRequestV1, ReprintResultV1 } from "@karst/authoring-surface/reprint-contract";
import {
  PROJECT_FOUNDATION_STATUS,
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  startControlServer,
  validateProjectRoot,
} from "@karst/project-service";
import { parseReprintArgs, runReprintCli } from "../src/project/reprint-command.js";
import type { ProjectCommandDependencies } from "../src/project/command-common.js";
import { nodeDuplexChannel } from "@karst/os/node";

const SNAPSHOT = Object.freeze({
  revision: 3 as const,
  accepted: Object.freeze({
    acceptedRevisionId: `apr2_b3:${"3".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"4".repeat(32)}` as const,
  }),
  head: Object.freeze({
    sessionId: "reprint-session",
    walEpoch: "reprint-epoch",
    seq: 4,
    projectId: `npr2_b3:${"0".repeat(32)}` as const,
  }),
  derivationContextId: `dc1_b3:${"5".repeat(32)}` as const,
});

function accepted(paths: readonly [string, ...string[]], noFolder = false): ReprintResultV1 {
  return Object.freeze({
    kind: "accepted",
    snapshot: SNAPSHOT,
    reprinted: paths,
    diagnostics: Object.freeze([]),
    sourceSynchronization: noFolder
      ? Object.freeze({ kind: "not-applicable" as const })
      : Object.freeze({ kind: "synchronized", acceptedHead: SNAPSHOT.head }),
    application: Object.freeze({ kind: "inactive" }),
    servedPromotion: Object.freeze({ kind: "none" }),
  });
}

describe("reprint command and tool", () => {
  it("parses optional module paths, any count, and says why a path is refused", () => {
    expect(parseReprintArgs([])).toEqual({ kind: "paths", paths: undefined });
    expect(parseReprintArgs(["src/b.tsx", "src/a.ts"])).toEqual({
      kind: "paths",
      paths: ["src/a.ts", "src/b.tsx"],
    });
    const many = Array.from(
      { length: 40 },
      (_, index) => `src/m${String(index).padStart(2, "0")}.tsx`,
    );
    expect(parseReprintArgs(many)).toEqual({ kind: "paths", paths: many });
    expect(parseReprintArgs(["--all"])).toEqual({ kind: "usage" });
    expect(parseReprintArgs(["src/app.css"])).toEqual({
      kind: "invalid",
      reason: expect.stringContaining('paths[0] "src/app.css" is not a project module path'),
    });
    expect(parseReprintArgs(["src/a.tsx", "src/a.tsx"])).toEqual({
      kind: "invalid",
      reason: 'reprint paths must be unique; "src/a.tsx" is repeated',
    });
    expect(parseReprintArgs(["../outside.tsx"])).toEqual({
      kind: "invalid",
      reason: expect.stringContaining('"../outside.tsx" is not a project module path'),
    });
  });

  it("submits reprint over the control socket and the product-agent tool", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-reprint-cli-"));
    let server: Awaited<ReturnType<typeof startControlServer>> | undefined;
    let mcpServer: ReturnType<typeof createMcpServerForSurface> | undefined;
    const client = new Client({ name: "reprint-test", version: "0.0.0" });
    try {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch"] },
        }),
      );
      const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
      const requested: (readonly string[] | undefined)[] = [];
      server = await startControlServer(
        project,
        {
          fs: nodeControlFileSystem,
          channel: nodeDuplexChannel,
          randomToken: () => "a".repeat(32),
        },
        {
          status: async () => PROJECT_FOUNDATION_STATUS,
          reprint: async (paths) => {
            requested.push(paths);
            if (paths === undefined)
              return {
                chunks: [{ kind: "unchanged", snapshot: SNAPSHOT, reprinted: [] }],
                remaining: [],
              };
            if (paths.includes("src/missing.tsx")) {
              return {
                chunks: [
                  {
                    kind: "refused",
                    diagnostics: [
                      {
                        code: "KST_PROJECT_CHANGE_INVALID",
                        fault: "user",
                        message:
                          "project change cannot be prepared: reprint names a module file the accepted project does not contain",
                        repair: {
                          id: "fix-project-change",
                          params: {
                            reason:
                              "reprint names a module file the accepted project does not contain",
                            path: "paths",
                            observed: ["src/missing.tsx"],
                          },
                        },
                      },
                    ],
                  },
                ],
                remaining: [],
              };
            }
            if (paths.includes("src/nofolder.tsx"))
              return { chunks: [accepted(paths, true)], remaining: [] };
            if (paths.length > 64) {
              // First chunk accepted, second held, the rest never submitted.
              return {
                chunks: [
                  accepted(paths.slice(0, 64) as unknown as [string, ...string[]]),
                  {
                    kind: "held",
                    diagnostics: [
                      {
                        code: "KST_INTERNAL_FAULT",
                        fault: "system",
                        message: "held for test",
                        repair: { id: "report-system-fault", params: { reason: "test" } },
                      },
                    ],
                  },
                ],
                remaining: paths.slice(128),
              };
            }
            return { chunks: [accepted(paths)], remaining: [] };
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

      expect(await runReprintCli(["--yes"], dependencies)).toBe(2);
      expect(errors).toEqual(["usage: karst reprint [<module-path>...]"]);
      errors.length = 0;
      expect(await runReprintCli(["src/app.css"], dependencies)).toBe(2);
      expect(errors).toEqual([
        expect.stringMatching(
          /^reprint: reprint paths\[0\] "src\/app.css" is not a project module path/u,
        ),
        "usage: karst reprint [<module-path>...]",
      ]);
      expect(requested).toEqual([]);

      expect(await runReprintCli([], dependencies)).toBe(0);
      expect(output).toEqual([
        "reprint: unchanged",
        "accepted-head: seq=4 project=npr2_b3:" + "0".repeat(32),
      ]);
      output.length = 0;

      expect(await runReprintCli(["src/b.tsx", "src/a.tsx"], dependencies)).toBe(0);
      expect(output).toEqual([
        "reprint: accepted",
        "accepted-head: seq=4 project=npr2_b3:" + "0".repeat(32),
        "reprinted: src/a.tsx",
        "reprinted: src/b.tsx",
        "source-synchronization: synchronized",
        "application: inactive",
        "served-promotion: none",
      ]);
      output.length = 0;

      expect(await runReprintCli(["src/nofolder.tsx"], dependencies)).toBe(0);
      expect(output).toContain("source-synchronization: no source folder");
      output.length = 0;

      expect(await runReprintCli(["src/missing.tsx"], dependencies)).toBe(1);
      expect(output[0]).toBe("reprint: refused");
      expect(output[1]).toContain("diagnostic: KST_PROJECT_CHANGE_INVALID");
      output.length = 0;

      // More than 64 named paths travel to the service, which reports each chunk.
      const many = Array.from(
        { length: 140 },
        (_, index) => `src/m${String(index).padStart(3, "0")}.tsx`,
      );
      expect(await runReprintCli(many, dependencies)).toBe(1);
      expect(output[0]).toBe("reprint: held");
      expect(output[1]).toBe("chunk 1: accepted");
      expect(output.filter((line) => line.startsWith("reprinted: "))).toHaveLength(64);
      expect(output).toContain("chunk 2: held");
      expect(output.filter((line) => line.startsWith("not-submitted: "))).toEqual(
        many.slice(128).map((path) => `not-submitted: ${path}`),
      );
      expect(output.at(-1)).toBe("run karst reprint again to reprint the remaining files");
      expect(requested).toEqual([
        undefined,
        ["src/a.tsx", "src/b.tsx"],
        ["src/nofolder.tsx"],
        ["src/missing.tsx"],
        many,
      ]);

      const toolRequests: ReprintRequestV1[] = [];
      const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
        reprint: async (request) => {
          toolRequests.push(request);
          return accepted(request.paths ?? ["src/a.tsx"]);
        },
      });
      mcpServer = createMcpServerForSurface(surface);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);
      const call = async (args: Record<string, unknown>, id?: string) => {
        const result = await client.callTool({
          name: "reprint",
          arguments: args,
          ...(id === undefined ? {} : { _meta: { "io.karst/invocation": { revision: 1, id } } }),
        });
        const content = result.content;
        if (!Array.isArray(content) || content[0]?.type !== "text")
          throw new Error("reprint returned no text");
        return (result.structuredContent ?? JSON.parse(content[0].text)) as Record<string, unknown>;
      };
      expect(await call({ paths: ["src/b.tsx"] }, `ati1_b3:${"1".repeat(32)}`)).toEqual({
        revision: 1,
        outcome: "served",
        value: JSON.parse(JSON.stringify(accepted(["src/b.tsx"]))),
      });
      expect(await call({}, `ati1_b3:${"2".repeat(32)}`)).toMatchObject({
        outcome: "served",
        value: { kind: "accepted", reprinted: ["src/a.tsx"] },
      });
      expect(toolRequests.map((request) => [request.invocationId, request.paths])).toEqual([
        [`ati1_b3:${"1".repeat(32)}`, ["src/b.tsx"]],
        [`ati1_b3:${"2".repeat(32)}`, undefined],
      ]);
      expect(await call({ paths: ["src/app.css"] }, `ati1_b3:${"3".repeat(32)}`)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }],
      });
      // The product-agent tool keeps the 64-file bound of one accepted change.
      expect(await call({ paths: many.slice(0, 65) }, `ati1_b3:${"4".repeat(32)}`)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_PROJECT_CHANGE_INVALID" }],
      });
      // The MCP boundary refuses a call without private invocation identity before any tool runs.
      expect(await call({})).toMatchObject({
        reason: "KST_TOOL_INVOCATION_CONTEXT_INVALID",
        repair: { id: "restore-tool-invocation-context" },
      });
      expect(toolRequests).toHaveLength(2);
    } finally {
      await client.close();
      await mcpServer?.close();
      await server?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
