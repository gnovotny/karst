/**
 * A module route's and a program entry's transaction begins at the invocation's first database
 * call, on a real host on both one-session engines. Each case opens nothing until a statement, holds
 * nothing while it waits before one, and commits the write with its success record or neither.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape } from "@karst/db/shape";
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { storageStatementReadClient } from "../src/storage/index.js";
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import {
  openTestEngineDatabase,
  type TestEngineDatabase,
  type TestEngineSeam,
} from "./fixtures/test-engine.js";

const TENANT = "first-database-call";
const BEARER = "first-database-call-bearer";
const SECRET = "first-database-call-signing-000000000";
const NOW = 1_700_000_000_000;
const QUOTA = {
  maxBytes: 1_000_000n,
  maxObjects: 1000n,
  maxFileBytes: 100_000,
  pendingFraction: 0.5,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  grantTtlMs: 60_000,
};

// `hold()` parks a caller until `open()`; `shut()` re-arms it for the next case. `late` keeps what a
// read made after its invocation returned answered.
const STATE = `let opened = false;
let release = undefined;
function hold() {
  return opened ? Promise.resolve() : new Promise((resolve) => { release = resolve; });
}
let late = undefined;
`;
/** The same entries for the module route and the program; `use` opens each body. */
const entries = (use: string) => `
export async function open() { ${use} opened = true; release?.(); return true; }
export async function shut() { ${use} opened = false; release = undefined; return true; }
export async function grant() { ${use} return await Storage.grantUpload({ accept: "image/png" }); }
export async function wait(input) {
  ${use}
  await hold();
  if (input.write) await create({ collection: "note", data: { label: input.label } });
  return input.label;
}
export async function write(input) {
  ${use}
  await create({ collection: "note", data: { label: input.label } });
  return input.label;
}
export async function writeThenThrow(input) {
  ${use}
  await create({ collection: "note", data: { label: input.label } });
  throw new Error("failed after the write");
}
export async function readThenWrite(input) {
  ${use}
  const metadata = await Storage.metadata({ ref: input.ref });
  await create({ collection: "note", data: { label: input.label } });
  return metadata.state;
}
export async function readBesideWrite(input) {
  ${use}
  const [metadata] = await Promise.all([
    Storage.metadata({ ref: input.ref }),
    create({ collection: "note", data: { label: input.label } }),
  ]);
  return metadata.state;
}
export async function writeThenReadLate(input) {
  ${use}
  late = undefined;
  await create({ collection: "note", data: { label: input.label } });
  const readLate = async () => {
    await hold();
    try {
      await Storage.metadata({ ref: input.ref });
      late = "answered";
    } catch (error) {
      late = error?.code ?? "uncoded";
    }
  };
  void readLate();
  return true;
}
export async function lateRead() { ${use} return late ?? null; }
`;
const IMPORTS = `import { collection, create } from "karst/db";
import { Storage } from "karst/storage";
`;
const MAIN = `"use server";
${IMPORTS}collection("note", { label: { type: "text" } });
${STATE}${entries("")}`;
const PROGRAM = `${IMPORTS.replace("collection, ", "")}${STATE}${entries('"use server";')}`;
const FILES = [{ path: "app/main.ts", source: MAIN }];

let artifact: VersionArtifact;

beforeAll(async () => {
  const project = await deriveProject(FILES);
  const file = project.files.find((entry) => entry.path === "app/main.ts")!;
  artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
}, 120_000);

/** Counts open transactions and fails one statement or one COMMIT on request. */
function faultSeam() {
  let open = 0;
  let refusedStatement: string | undefined;
  let refuseCommitAfter: string | undefined;
  let commitArmed = false;
  const seam: TestEngineSeam = {
    beforeStatement(sql) {
      if (refusedStatement !== undefined && sql.includes(refusedStatement)) {
        refusedStatement = undefined;
        throw new Error("injected statement failure");
      }
      if (refuseCommitAfter !== undefined && sql.toLowerCase().includes(refuseCommitAfter)) {
        refuseCommitAfter = undefined;
        commitArmed = true;
      }
    },
    async frame(run) {
      open += 1;
      try {
        return await run(() => {
          if (!commitArmed) return;
          commitArmed = false;
          throw new Error("injected commit failure");
        });
      } finally {
        open -= 1;
      }
    },
  };
  return {
    seam,
    open: () => open,
    /** Fails the next statement holding `text`. */
    refuseStatement(text: string) {
      refusedStatement = text;
    },
    /** Fails the COMMIT of the transaction that next runs a statement holding `text`. */
    refuseCommitAfter(text: string) {
      refuseCommitAfter = text;
    },
  };
}

interface Input {
  readonly label?: string;
  readonly write?: boolean;
  readonly ref?: string;
}

interface Caller {
  readonly name: string;
  readonly call: (
    entry: string,
    input?: Input,
  ) => Promise<{ readonly ok: boolean; readonly value?: unknown; readonly body: unknown }>;
  /** This caller's request records with outcome `ok`. */
  readonly okRecords: () => Promise<number>;
}

describe.each(["sqlite", "pglite"] as const)("first database call on %s", (engine) => {
  let host: ServerHost;
  let database: TestEngineDatabase;
  let root: string;
  const faults = faultSeam();
  const callers: Caller[] = [];
  const records = engine === "sqlite" ? "karst_request_records" : "karst.request_records";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-first-database-call-"));
    database = await openTestEngineDatabase(engine, { hostTables: true, seam: faults.seam });
    await createShapeDatabaseTransactionBinding(
      database.port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
    const image = await new FsArtifactStore(root).publish(artifact);
    const signing = new MemorySigningKeyStore();
    await signing.insertJwk(await generateKeyRow("ES256", SECRET, NOW, null));
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: {} as HostConfig["pg"],
      authToken: BEARER,
      applicationDatabasePort: database.port,
      ...(engine === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
      budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      nowSource: () => NOW,
      storageEnabled: true,
      storageDatabase: database.hostPort,
      storageReadClient: storageStatementReadClient(database.hostPort),
      storageSigning: { store: signing, secret: SECRET },
      storageNewJti: () => globalThis.crypto.randomUUID(),
      storageQuota: QUOTA,
    });
    await host.listen();
    await host.activate(artifact.v);
    const origin = `http://127.0.0.1:${host.port()}`;
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await response.json()) as {
        readonly ok: boolean;
        readonly value?: unknown;
        readonly encodedResult?: string;
      };
    };
    const okRecords = async (route: string): Promise<number> => {
      const rows = await database.query(
        `select count(*) as n from ${records} where route like '${route}' and outcome = 'ok'`,
      );
      return Number(rows.rows[0]!["n"]);
    };
    callers.push({
      name: "module route",
      call: async (entry, input = {}) => {
        const body = await post(`/app/main.ts/${entry}`, input);
        return { ok: body.ok, value: body.value, body };
      },
      okRecords: () => okRecords("app/main.ts/%"),
    });

    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: { releaseImageId: image, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
    });
    const program = await programServerSuccessor({
      selected,
      appFiles: FILES,
      programPath: "program/notes.ts",
      programSource: PROGRAM,
      live: [],
    });
    const activation = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.activate}`, {
      method: "POST",
      headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/octet-stream" },
      body: Buffer.from(program.bytes),
    });
    expect(await activation.json(), "program activation").toMatchObject({ ok: true });
    callers.push({
      name: "program entry",
      call: async (entry, input = {}) => {
        const tuple = encodeTransportTuple([input]);
        if (!tuple.ok) throw new Error(tuple.failure.reason);
        const body = await post(PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
          activationId: program.binding.activationId,
          entryId: program.entries.get(entry)!,
          encodedArgs: tuple.encoded,
        });
        if (!body.ok || body.encodedResult === undefined) return { ok: false, body };
        const decoded = decodeOperationResult(body.encodedResult) as {
          readonly ok: boolean;
          readonly value?: unknown;
        };
        return { ok: decoded.ok, value: decoded.value, body };
      },
      okRecords: () => okRecords("program:%"),
    });
  }, 120_000);
  afterAll(async () => {
    await host?.close();
    await database?.close();
    await rm(root, { recursive: true, force: true });
  });

  let uploads = 0;
  /** A fresh object, pending: no row holds it. */
  const upload = async (): Promise<string> => {
    const origin = `http://127.0.0.1:${host.port()}`;
    const grant = await callers[0]!.call("grant");
    expect(grant, "grant").toMatchObject({ ok: true });
    uploads += 1;
    const response = await fetch(`${origin}/storage`, {
      method: "POST",
      headers: { "x-karst-grant": String(grant.value), "content-type": "image/png" },
      body: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from(`${engine}-${uploads}`),
      ]),
    });
    const body = (await response.json()) as { readonly value: { readonly ref: string } };
    expect(body, "upload").toMatchObject({ ok: true });
    return body.value.ref;
  };
  const labels = async (): Promise<string[]> =>
    (await database.query("select label from note order by label")).rows.map((row) =>
      String(row["label"]),
    );
  /** Fails fast instead of waiting behind a lock until the held invocation's deadline. */
  const unblocked = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([
      work,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("blocked behind the held invocation")), 3_000).unref();
      }),
    ]);

  describe.each([
    ["module route", 0],
    ["program entry", 1],
  ])("%s", (_, index) => {
    let caller: Caller;
    beforeEach(async () => {
      caller = callers[index]!;
      expect((await caller.call("shut")).ok).toBe(true);
    });

    // The entry reaches the database, so only the run decides whether a transaction begins.
    it.each([
      ["no database use", false],
      ["a write after the wait", true],
    ])("holds no transaction while it waits, with %s", async (_, write) => {
      const label = `${caller.name}-wait-${write}-${engine}`;
      const held = caller.call("wait", { label, write });
      // The invocation has reached its wait once another call can run beside it.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(faults.open()).toBe(0);
      const beside = `${label}-beside`;
      expect(await unblocked(caller.call("write", { label: beside }))).toMatchObject({ ok: true });
      expect(await unblocked(labels())).toContain(beside);
      expect((await caller.call("open")).ok).toBe(true);
      expect(await held).toMatchObject({ ok: true });
      expect((await labels()).includes(label)).toBe(write);
    });

    // A read before the first database call runs in its own transaction; the write then begins one.
    it.each([
      ["then writes", "readThenWrite"],
      ["beside a write", "readBesideWrite"],
    ])("reads metadata %s, and both commit", async (_, entry) => {
      const ref = await upload();
      const label = `${caller.name}-${entry}-${engine}`;
      const answer = await unblocked(caller.call(entry, { label, ref }));
      expect(answer, JSON.stringify(answer.body)).toMatchObject({ ok: true, value: "pending" });
      expect(await labels()).toContain(label);
    });

    it("commits a write with its success record", async () => {
      const before = await caller.okRecords();
      const label = `${caller.name}-committed-${engine}`;
      expect(await caller.call("write", { label })).toMatchObject({ ok: true });
      expect(await labels()).toContain(label);
      expect(await caller.okRecords()).toBe(before + 1);
    });

    it.each([
      ["a throw after the write", "throw"],
      ["a failed success record", "record"],
      ["a failed COMMIT", "commit"],
    ] as const)("leaves neither the write nor its success record after %s", async (_, fault) => {
      const before = await caller.okRecords();
      const label = `${caller.name}-${fault}-${engine}`;
      if (fault === "record") faults.refuseStatement("request_records");
      if (fault === "commit") faults.refuseCommitAfter("insert into");
      const answer = await caller.call(fault === "throw" ? "writeThenThrow" : "write", { label });
      expect(answer.ok, JSON.stringify(answer.body)).toBe(false);
      expect(await labels()).not.toContain(label);
      expect(await caller.okRecords()).toBe(before);
    });
  });

  // The Worker refuses a capability call of an ended invocation before it reaches the host. A
  // program's late call instead retires its activation (KST_PROGRAM_DISPATCH_REFUSED), so this runs on the route only.
  it("refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST for a route's metadata read after the invocation returned", async () => {
    const route = callers[0]!;
    expect((await route.call("shut")).ok).toBe(true);
    const ref = await upload();
    const label = `late-${engine}`;
    expect(await route.call("writeThenReadLate", { label, ref })).toMatchObject({ ok: true });
    expect(await labels()).toContain(label);
    expect((await route.call("open")).ok).toBe(true);
    await expect
      .poll(async () => (await route.call("lateRead")).value, { timeout: 5_000 })
      .toBe("KST_CAPABILITY_USED_OUTSIDE_REQUEST");
  });
});
