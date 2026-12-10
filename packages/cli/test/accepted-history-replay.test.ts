import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { openAcceptedProjectHistoryReadOnlyInternal } from "@karst/authoring/internal/accepted-history-recovery";
import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import { createDeterministicAcceptedHistoryCommit } from "../../authoring/test/accepted-project-history-fixture.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPostgresTestDatabase } from "../../app-host/test/fixtures/postgres-test-database.js";
import { nodeProjectRootFileSystem } from "@karst/project-service";
import { renderKarstMetadataDdl } from "@karst/db/shape";

import type {
  AcceptedHistoryLoadedRevision,
  AcceptedHistoryReadPort,
  AcceptedHistorySelector,
} from "../src/replay/accepted-history-resolver.js";
import {
  ACCEPTED_HISTORY_REPLAY_USAGE,
  acceptedHistoryPgActivationPort,
  nodeAcceptedHistoryReplayDependencies,
  runAcceptedHistoryReplay,
  runAcceptedHistoryReplayForRequest,
  runAcceptedHistoryReplayCli,
} from "../src/accepted-history-replay.js";
import { runCli } from "../src/bin.js";

const selector: AcceptedHistorySelector = {
  head: {
    sessionId: "session-cli",
    walEpoch: "epoch-cli",
    seq: 0,
    projectId: `npr2_b3:${"1".repeat(32)}`,
  },
  acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"3".repeat(32)}`,
};

function loaded(
  acceptedSelector: AcceptedHistorySelector = selector,
): AcceptedHistoryLoadedRevision {
  return {
    accepted: {
      revision: 3,
      ...acceptedSelector,
      sourceManifestId: `sm1_b3:${"4".repeat(32)}`,
      projectAssetManifestId: `pam1_b3:${"5".repeat(32)}`,
      derivedManifestId: `dm2_b3:${"6".repeat(32)}`,
      normalizedProjectRevisionId: acceptedSelector.head.projectId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: `dc1_b3:${"7".repeat(32)}`,
      },
      admission: {} as never,
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    },
    material: {
      source: { revision: 1, files: [] },
      assets: { revision: 1, assets: [] },
      normalized: {} as never,
      sidecars: [],
    },
  } as unknown as AcceptedHistoryLoadedRevision;
}

function history(): AcceptedHistoryReadPort {
  return {
    async loadAcceptedRevisionMaterial() {
      return loaded();
    },
  };
}

describe("accepted-history CLI composition", () => {
  it("resolves an exact accepted selector", async () => {
    const result = await runAcceptedHistoryReplay({ history: history(), selector });
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") expect(result.resolution.selector).toEqual(selector);
  });

  it("exposes the final accepted record without a predecessor closure count", async () => {
    const result = await runAcceptedHistoryReplay({ history: history(), selector });
    if (result.kind !== "resolved") throw new Error("expected resolution");
    expect(result.resolution.accepted.revision).toBe(3);
    expect(result.resolution).not.toHaveProperty("retainedObjectIds");
  });

  it("uses the same exact resolver through the named alias", async () => {
    const result = await runAcceptedHistoryReplay({ history: history(), selector });
    expect(result.kind).toBe("resolved");
  });

  it("returns a coded refusal when verified material is missing", async () => {
    const result = await runAcceptedHistoryReplay({
      selector,
      history: {
        async loadAcceptedRevisionMaterial() {
          throw Object.assign(new Error("missing retained material"), {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system",
            reason: "missing-closure",
            repair: {
              id: "report-system-fault",
              params: {
                component: "accepted-history-integrity",
                reason: "missing-closure",
                artifactId: "unit-a",
              },
            },
          });
        },
      },
    });
    expect(result).toMatchObject({ kind: "refused", code: "KST_HISTORY_INTEGRITY_FAILED" });
  });

  it("returns a coded refusal when history returns another selector", async () => {
    const result = await runAcceptedHistoryReplay({
      selector,
      history: {
        async loadAcceptedRevisionMaterial() {
          return {
            ...loaded(),
            accepted: {
              ...loaded().accepted,
              acceptedRecordId: `aprr3_b3:${"9".repeat(32)}`,
            },
          } as unknown as AcceptedHistoryLoadedRevision;
        },
      },
    });
    expect(result).toMatchObject({ kind: "refused", code: "KST_REPLAY_SELECTOR_MISMATCH" });
  });

  it("dispatches the real accepted replay command with a project id", async () => {
    let output = "";
    let error = "";
    const code = await runAcceptedHistoryReplayCli(
      [
        "prj_cli",
        "--session",
        selector.head.sessionId,
        "--epoch",
        selector.head.walEpoch,
        "--sequence",
        "0",
        "--head-project",
        selector.head.projectId,
        "--revision",
        selector.acceptedRevisionId,
        "--record",
        selector.acceptedRecordId,
      ],
      {
        env: { KARST_ACCEPTED_HISTORY_ROOT: "/history" },
        stdout: {
          write: (value) => {
            output += value;
          },
        },
        stderr: {
          write: (value) => {
            error += value;
          },
        },
        openHistory: () => ({ currentSelector: () => selector, history: history() }),
      },
    );
    expect(code).toBe(0);
    expect(error).toBe("");
    expect(JSON.parse(output)).toMatchObject({
      kind: "accepted-replay",
      acceptedRecordId: selector.acceptedRecordId,
    });
    expect(ACCEPTED_HISTORY_REPLAY_USAGE).toContain("<projectId>");
  });

  it("replays a stored opening through the real reader", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-replay-"));
    try {
      const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
        sessionId: "history-v2",
        walEpoch: "epoch",
        mode: "offline",
      });
      store.commitAcceptance(
        await createDeterministicAcceptedHistoryCommit(
          { revision: 1, files: [] },
          { revision: 1, assets: [] },
        ),
      );
      store.close();
      const reader = await openAcceptedProjectHistoryReadOnlyInternal(join(root, "history"));
      try {
        const stored = reader.currentSelector()!;
        let output = "";
        let error = "";
        const code = await runAcceptedHistoryReplayCli(
          [
            "prj_cli",
            "--session",
            stored.head.sessionId,
            "--epoch",
            stored.head.walEpoch,
            "--sequence",
            String(stored.head.seq),
            "--head-project",
            stored.head.projectId,
            "--revision",
            stored.acceptedRevisionId,
            "--record",
            stored.acceptedRecordId,
          ],
          {
            env: { KARST_ACCEPTED_HISTORY_ROOT: root },
            stdout: { write: (value) => void (output += value) },
            stderr: { write: (value) => void (error += value) },
            openHistory: () => ({ currentSelector: () => stored, history: reader }),
          },
        );
        expect(error).toBe("");
        expect(code).toBe(0);
        expect(JSON.parse(output)).toMatchObject({
          kind: "accepted-replay",
          selector: stored,
          acceptedRecordId: stored.acceptedRecordId,
        });
      } finally {
        await reader.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("binds the production reader to the validated current project assertion", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-replay-root-"));
    await writeFile(
      join(root, "karst.config.json"),
      `${JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      })}\n`,
    );
    const opened: string[] = [];
    let closes = 0;
    const production = nodeAcceptedHistoryReplayDependencies({
      cwd: root,
      projectFs: nodeProjectRootFileSystem,
      openProjectHistory: async (project) => {
        opened.push(project.root);
        return {
          nativeFilesystem: true,
          currentSelector: () => selector,
          newestDeliveredSelector: () => null,
          readCatalogRecords: () => new Map(),
          readHistoryPage: async () =>
            ({
              observationVersion: 0,
              order: "newest-first",
              entries: [],
              nextCursor: null,
            }) as never,
          readMilestonesPage: async () =>
            ({
              observationVersion: 0,
              entries: [],
              nextCursor: null,
              defaultMilestoneId: null,
            }) as never,
          readMilestoneMembersPage: async () =>
            ({ observationVersion: 0, milestoneId: "", entries: [], nextCursor: null }) as never,
          readRevisionAnnotation: async () => null,
          readMilestone: async () => null,
          readDefaultMilestoneId: async () => null,
          readViewSelection: async () => ({ mode: "latest", generation: 0 }) as const,
          loadAcceptedRevision: async () => loaded().accepted,
          loadAcceptedRevisionMaterial: history().loadAcceptedRevisionMaterial,
          loadEvidence: async () => ({}) as never,
          loadUserHistoryEvidence: async () => ({}) as never,
          deliveryStatus: () => ({ kind: "none" }) as never,
          close: async () => {
            closes += 1;
          },
        };
      },
    });
    try {
      const bound = await production.openHistory!(selector.head.projectId);
      expect(bound).toMatchObject({ history: expect.any(Object) });
      await bound.close?.();
      await expect(production.openHistory!("npr2_b3:" + "9".repeat(32))).rejects.toThrow(
        "differs from the current accepted project",
      );
      expect(opened).toEqual([root, root]);
      expect(closes).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("routes replay accepted through the top-level CLI", async () => {
    let output = "";
    const code = await runCli(
      [
        "replay",
        "accepted",
        "prj_cli",
        "--session",
        selector.head.sessionId,
        "--epoch",
        selector.head.walEpoch,
        "--sequence",
        "0",
        "--head-project",
        selector.head.projectId,
        "--revision",
        selector.acceptedRevisionId,
        "--record",
        selector.acceptedRecordId,
      ],
      {
        acceptedReplay: {
          env: { KARST_ACCEPTED_HISTORY_ROOT: "/history" },
          stdout: {
            write: (value) => {
              output += value;
            },
          },
          stderr: { write: () => undefined },
          openHistory: () => ({ currentSelector: () => selector, history: history() }),
        },
      },
    );
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      kind: "accepted-replay",
      selector,
    });
  });

  it("accepts a historical selector when the live current head has advanced", async () => {
    let output = "";
    let error = "";
    const current: AcceptedHistorySelector = {
      ...selector,
      head: { ...selector.head, seq: 1 },
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    };
    const code = await runAcceptedHistoryReplayCli(
      [
        "prj_cli",
        "--session",
        selector.head.sessionId,
        "--epoch",
        selector.head.walEpoch,
        "--sequence",
        "0",
        "--head-project",
        selector.head.projectId,
        "--revision",
        selector.acceptedRevisionId,
        "--record",
        selector.acceptedRecordId,
      ],
      {
        env: { KARST_ACCEPTED_HISTORY_ROOT: "/history" },
        stdout: {
          write: (value) => {
            output += value;
          },
        },
        stderr: {
          write: (value) => {
            error += value;
          },
        },
        openHistory: () => ({ currentSelector: () => current, history: history() }),
      },
    );
    expect(code).toBe(0);
    expect(error).toBe("");
    expect(JSON.parse(output)).toMatchObject({
      kind: "accepted-replay",
      acceptedRevisionId: selector.acceptedRevisionId,
    });
  });

  it("resolves the occurrence a request served under without using current", async () => {
    const selected: AcceptedHistorySelector = {
      ...selector,
      head: { ...selector.head, seq: 2 },
      acceptedRevisionId: `apr2_b3:${"c".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"d".repeat(32)}`,
    };
    const result = await runAcceptedHistoryReplayForRequest({
      history: {
        async loadAcceptedRevisionMaterial() {
          return loaded(selected);
        },
      },
      activations: {
        servingVersionOf: async (requestId) =>
          requestId === "req-historical" ? "v-historical" : undefined,
        forVersion: async (v) => ({
          v,
          acceptedHead: selected.head,
          acceptedRevisionId: selected.acceptedRevisionId,
          acceptedRecordId: selected.acceptedRecordId,
        }),
      },
      requestId: "req-historical",
    });
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") {
      expect(result.resolution.selector).toEqual(selected);
      expect(result.resolution.activation?.v).toBe("v-historical");
    }
  });

  it("refuses a request without a record", async () => {
    const result = await runAcceptedHistoryReplayForRequest({
      history: history(),
      activations: {
        servingVersionOf: async () => undefined,
        forVersion: async () => {
          throw new Error("must not look up an activation");
        },
      },
      requestId: "req-missing",
    });
    expect(result).toMatchObject({ kind: "refused", code: "KST_REPLAY_SELECTOR_NOT_FOUND" });
  });

  it("dispatches --request through the request record, activation index and exact history loader", async () => {
    const selected: AcceptedHistorySelector = {
      ...selector,
      head: { ...selector.head, seq: 3 },
      acceptedRevisionId: `apr2_b3:${"e".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"f".repeat(32)}`,
    };
    const events: string[] = [];
    let output = "";
    const code = await runAcceptedHistoryReplayCli(["prj_cli", "--request", "req-cli"], {
      env: {
        KARST_ACCEPTED_HISTORY_ROOT: "/history",
        KARST_TENANT_ID: "tenant-cli",
      },
      stdout: {
        write: (value) => {
          output += value;
        },
      },
      stderr: { write: () => undefined },
      openHistory: () => ({
        currentSelector: () => {
          events.push("current-lineage");
          return selector;
        },
        history: {
          async loadAcceptedRevisionMaterial(request) {
            events.push(`load:${request.acceptedRecordId}`);
            return loaded(selected);
          },
        },
      }),
      openActivations: (tenantId, lineage) => ({
        activations: {
          async servingVersionOf(requestId) {
            events.push(
              `request:${tenantId}:${lineage.sessionId}:${lineage.walEpoch}:${requestId}`,
            );
            return "v-historical-request";
          },
          async forVersion(v) {
            events.push(`activation:${v}`);
            return {
              v,
              acceptedHead: selected.head,
              acceptedRevisionId: selected.acceptedRevisionId,
              acceptedRecordId: selected.acceptedRecordId,
            };
          },
        },
      }),
    });
    expect(code).toBe(0);
    expect(events).toEqual([
      "current-lineage",
      "request:tenant-cli:session-cli:epoch-cli:req-cli",
      "activation:v-historical-request",
      `load:${selected.acceptedRecordId}`,
    ]);
    expect(JSON.parse(output)).toMatchObject({
      selector: selected,
      servingVersion: "v-historical-request",
    });
  });

  it("selects a version's latest activation of the tenant and lineage across project ids", async () => {
    const database = await openPostgresTestDatabase();
    try {
      await database.exec(renderKarstMetadataDdl());
      const historical = {
        ...selector,
        head: { ...selector.head, seq: 1, projectId: `npr2_b3:${"a".repeat(32)}` },
        acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"3".repeat(32)}`,
      } satisfies AcceptedHistorySelector;
      const current = {
        ...selector,
        head: { ...selector.head, seq: 2, projectId: `npr2_b3:${"4".repeat(32)}` },
        acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
      } satisfies AcceptedHistorySelector;
      const foreignLineage = {
        ...current,
        head: { ...current.head, sessionId: "session-foreign" },
        acceptedRecordId: `aprr3_b3:${"7".repeat(32)}`,
      } satisfies AcceptedHistorySelector;
      // Activation order is insertion order; the LSN column runs backwards to
      // show that it does not order the selection.
      const rows = [
        ["tenant-cli", "v-same", historical, "0/40"],
        ["tenant-cli", "v-same", current, "0/30"],
        ["tenant-cli", "v-same", foreignLineage, "0/20"],
        [
          "tenant-foreign",
          "v-same",
          { ...current, acceptedRecordId: `aprr3_b3:${"8".repeat(32)}` },
          "0/10",
        ],
      ] as const;
      for (const [tenantId, moduleId, row, lsn] of rows) {
        await database.query(
          `insert into karst.version_activations
             ("tenantId", "moduleId", "acceptedHead", "acceptedRevisionId", "acceptedRecordId", "lsn")
           values ($1, $2, $3::jsonb, $4, $5, $6::pg_lsn)`,
          [
            tenantId,
            moduleId,
            JSON.stringify(row.head),
            row.acceptedRevisionId,
            row.acceptedRecordId,
            lsn,
          ],
        );
      }
      await database.query(
        `insert into karst.request_records
           ("requestId", "tenantId", route, v, meters, outcome, "argsHash")
         values ('req-1', 'tenant-cli', 'list', 'v-same', '{}'::jsonb, 'ok', 'b3:args'),
                ('req-1', 'tenant-foreign', 'list', 'v-other', '{}'::jsonb, 'ok', 'b3:args')`,
      );
      // A request a server preview served names the candidate's version; it is never replayed.
      await database.query(
        `insert into karst.request_records
           ("requestId", "tenantId", route, v, meters, outcome, "argsHash", pin)
         values ('req-preview', 'tenant-cli', 'list', 'v-same', '{}'::jsonb, 'ok', 'b3:args',
                 '{"source":"preview"}'::jsonb)`,
      );
      const port = acceptedHistoryPgActivationPort(database, "tenant-cli", {
        sessionId: selector.head.sessionId,
        walEpoch: selector.head.walEpoch,
      });
      await expect(port.servingVersionOf("req-1")).resolves.toBe("v-same");
      await expect(port.servingVersionOf("req-missing")).resolves.toBeUndefined();
      await expect(port.servingVersionOf("req-preview")).resolves.toBeUndefined();
      await expect(port.forVersion("v-same")).resolves.toEqual({
        v: "v-same",
        acceptedHead: current.head,
        acceptedRevisionId: current.acceptedRevisionId,
        acceptedRecordId: current.acceptedRecordId,
      });
      await expect(port.forVersion("v-other")).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });

  it("refuses --request before activation lookup when history has no lineage", async () => {
    let openedActivations = false;
    let error = "";
    const code = await runAcceptedHistoryReplayCli(["prj_cli", "--request", "req-1"], {
      env: {
        KARST_ACCEPTED_HISTORY_ROOT: "/history",
        KARST_TENANT_ID: "tenant-cli",
      },
      stderr: {
        write: (value) => {
          error += value;
        },
      },
      openHistory: () => ({
        currentSelector: () => null,
        history: history(),
      }),
      openActivations: () => {
        openedActivations = true;
        throw new Error("must not open");
      },
    });
    expect(code).toBe(1);
    expect(error).toContain("requires an accepted history head");
    expect(openedActivations).toBe(false);
  });

  it("refuses mixing --request with caller-selected accepted identity", async () => {
    let error = "";
    const code = await runAcceptedHistoryReplayCli(
      ["prj_cli", "--request", "req-1", "--session", "session-cli"],
      {
        stderr: {
          write: (value) => {
            error += value;
          },
        },
      },
    );
    expect(code).toBe(2);
    expect(error).toContain("--request cannot be combined");
  });

  it("reports missing activation tenant configuration before opening history", async () => {
    let error = "";
    let opened = false;
    const code = await runAcceptedHistoryReplayCli(["prj_cli", "--request", "req-1"], {
      env: { KARST_ACCEPTED_HISTORY_ROOT: "/history" },
      stderr: {
        write: (value) => {
          error += value;
        },
      },
      openHistory: () => {
        opened = true;
        throw new Error("must not open");
      },
      openActivations: () => {
        throw new Error("must not open");
      },
    });
    expect(code).toBe(2);
    expect(error).toContain("KARST_TENANT_ID");
    expect(opened).toBe(false);
  });
});

describe("request replay activation selection (#1205)", () => {
  it("selects the activation a request served under when its record overlaps a later activation", async () => {
    const database = await openPostgresTestDatabase({ max: 4 });
    try {
      await database.exec(renderKarstMetadataDdl());
      const occurrence = (seq: number, digit: string): AcceptedHistorySelector => ({
        head: { ...selector.head, seq, projectId: `npr2_b3:${digit.repeat(32)}` },
        acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
      });
      const first = occurrence(1, "a");
      const second = occurrence(2, "b");
      const insertActivation = (
        client: { query(sql: string, values: unknown[]): Promise<unknown> },
        v: string,
        accepted: AcceptedHistorySelector,
      ) =>
        client.query(
          `insert into karst.version_activations
           ("tenantId", "moduleId", "acceptedHead", "acceptedRevisionId", "acceptedRecordId", "lsn")
         values ('tenant-cli', $1, $2::jsonb, $3, $4, pg_current_wal_insert_lsn())`,
          [
            v,
            JSON.stringify(accepted.head),
            accepted.acceptedRevisionId,
            accepted.acceptedRecordId,
          ],
        );
      await insertActivation(database.pool, "v-first", first);
      // The second activation records its position; then a request served by the
      // first version writes, records its transaction identity and commits before
      // the activation commits, so the record's identity sorts after the activation.
      await database.session(async (activation) => {
        await activation.query("begin");
        await insertActivation(activation, "v-second", second);
        await database.transaction(async (request) => {
          await request.query("create table public.note (id int)");
          await request.query("insert into public.note values (1)");
          await request.query(
            `insert into karst.request_records
               ("requestId", "tenantId", route, v, meters, "substrateTxn", outcome, "argsHash")
             values ('req-1', 'tenant-cli', 'addNote', 'v-first', '{}'::jsonb,
               jsonb_build_object('kind', 'pg-lsn', 'value', pg_current_wal_insert_lsn()::text),
               'ok', 'b3:args')`,
          );
        });
        await activation.query("commit");
      });
      const recorded = await database.query<{ ahead: boolean }>(
        `select (r."substrateTxn"->>'value')::pg_lsn > a.lsn as ahead
           from karst.request_records r, karst.version_activations a
          where r."requestId" = 'req-1' and a."moduleId" = 'v-second'`,
      );
      expect(recorded.rows[0]!.ahead).toBe(true);

      const byRecord = new Map([first, second].map((value) => [value.acceptedRecordId, value]));
      let output = "";
      let error = "";
      const code = await runAcceptedHistoryReplayCli(["prj_cli", "--request", "req-1"], {
        env: { KARST_TENANT_ID: "tenant-cli" },
        stdout: {
          write: (value) => {
            output += value;
          },
        },
        stderr: {
          write: (value) => {
            error += value;
          },
        },
        openHistory: () => ({
          currentSelector: () => second,
          history: {
            async loadAcceptedRevisionMaterial(request) {
              return loaded(byRecord.get(request.acceptedRecordId)!);
            },
          },
        }),
        openActivations: (tenantId, lineage) => ({
          activations: acceptedHistoryPgActivationPort(database, tenantId, lineage),
        }),
      });
      expect(error).toBe("");
      expect(code).toBe(0);
      expect(JSON.parse(output)).toMatchObject({
        servingVersion: "v-first",
        acceptedRecordId: first.acceptedRecordId,
      });
    } finally {
      await database.close();
    }
  });
});
