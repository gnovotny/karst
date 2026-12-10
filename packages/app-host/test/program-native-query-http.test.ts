import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { renderKarstMetadataDdl } from "@karst/db/shape";

import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const TENANT = "program-native-query-http";
const TOKEN = "program-native-query-http-bearer";
const RUNTIME_IDENTITY = `b3:${"a".repeat(32)}`;
const PROGRAM_PATH = "karst-programs/query/main.tsx";
const APP_FILES = [
  {
    path: "src/App.tsx",
    source: "export default function App() { return <main>application</main>; }",
  },
  {
    path: "src/source.ts",
    source: `
import { currentUser } from "karst/auth";
import { create, find } from "karst/db";

export async function whoReads(): Promise<{ readonly id: string } | null> {
  "use server";
  return currentUser();
}

export async function listTitles(): Promise<readonly { title: string }[]> {
  "use server";
  return find({ collection: "task", select: { title: true }, sort: [{ title: "asc" }], limit: null });
}

export async function writeTitle(title: string): Promise<string> {
  "use server";
  await create({ collection: "task", data: { title }, select: { id: true } });
  return title;
}
`,
  },
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db"; export const Task = collection("task", { title: { type: "text", required: true } });',
  },
] as const;
const PROGRAM_SOURCE = `
import { query } from "@solidjs/router";
import { currentUser } from "karst/auth";
export function who() { "use server"; return currentUser(); }
import { listTitles, whoReads, writeTitle } from "../../src/source";
const whoRead = query(whoReads, "program-who");
const titles = query(listTitles, "program-titles");
const write = query(writeTitle, "program-write");
export function Main() { return <button onClick={() => titles()}>read</button>; }
`;

const hosts: ServerHost[] = [];
const databases: PostgresTestDatabase[] = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
  await Promise.all(databases.splice(0).map((database) => database.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function post(host: ServerHost, path: string, body: Uint8Array | object) {
  const response = await fetch(`http://127.0.0.1:${host.port()}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": body instanceof Uint8Array ? "application/octet-stream" : "application/json",
    },
    body: body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body),
  });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return answer;
}

describe("Program-only native query HTTP authority", () => {
  it.each(["esm", "interpreter"] as const)(
    "reads the authentic %s application image and refuses a write source without changing data",
    {
      timeout: 30_000,
    },
    async (executor) => {
      const database = await openPostgresTestDatabase();
      databases.push(database);
      await database.exec(`${renderKarstMetadataDdl()}
      create table public.task (id uuid primary key, title text not null);
      insert into public.task values ('00000000-0000-8000-8000-000000000001', 'kept');`);
      const sql: string[] = [];
      const project = await deriveProject(APP_FILES, {
        routing: undefined,
        artifactPins: {
          programId: "program:program-native-query-http",
          activationId: "activation:program-native-query-http",
        },
      });
      const artifact = await buildAcceptedProjectArtifact({
        project,
        tenantId: TENANT,
        admissionConfiguration: {
          ...DEFAULT_ADMISSION_CONFIGURATION_V1,
          defaultExecutor: { client: executor, server: executor },
        },
        coordinate: {
          kind: "publication",
          versionId: `program-native-query-${executor}`,
          carrierPath: "src/App.tsx",
        },
      });
      const root = await mkdtemp(join(tmpdir(), "karst-program-native-query-http-"));
      roots.push(root);
      const image = await new FsArtifactStore(root).publish(artifact);
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: { releaseImageId: image, runtimePackageMaterialIdentity: RUNTIME_IDENTITY },
      });
      // Neither application source function is wrapped by an ordinary Router query.
      expect(selected.operationCatalog.size).toBe(0);
      expect(selected.nativeSolidDataOperations).toBeUndefined();
      const now = 1_700_000_000_000;
      const userId = "00000000-0000-8000-8000-000000000001";
      const assertion = createUserAssertionSigner(TENANT);
      const userToken = assertion.mint(
        {
          sub: userId,
          sid: "session-ada",
          name: "Ada",
          email: "ada@example.test",
          platformRole: null,
          roles: [],
        },
        now,
      );
      const host = new ServerHost({
        tenantId: TENANT,
        artifactRoot: root,
        port: 0,
        // Only the application port is usable.
        pg: { ...database.config, port: 1 },
        authToken: TOKEN,
        runtimePackageMaterialIdentity: RUNTIME_IDENTITY,
        nowSource: () => now,
        userAssertion: createUserAssertionVerifier(assertion.verification),
        applicationDatabasePort: database.port((statement) => sql.push(statement)),
        budgets: { allocPerRequest: 20_000, residueDeadlineMs: 5_000 },
      });
      hosts.push(host);
      await host.listen();
      await host.activate(artifact.v);
      const fixture = await programServerSuccessor({
        selected,
        appFiles: APP_FILES,
        programPath: PROGRAM_PATH,
        programSource: PROGRAM_SOURCE,
        live: [],
      });
      expect(fixture.entries.size).toBe(1);
      const activated = await post(host, PROGRAM_SERVER_HOST_PATHS_V1.activate, fixture.bytes);
      expect(activated).toMatchObject({
        ok: true,
        activation: {
          activationId: fixture.binding.activationId,
          entryIds: [...fixture.entries.values()],
          querySourceIds: fixture.binding.querySources.map((source) => source.querySourceId),
        },
      });
      const call = async (exportName: string, args: readonly unknown[], token?: string) => {
        const source = fixture.binding.querySources.find((row) => row.exportName === exportName);
        if (source === undefined) throw new Error(`missing genuine query source ${exportName}`);
        const tuple = encodeTransportTuple(args);
        if (!tuple.ok) throw new Error(tuple.failure.reason);
        return post(host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
          activationId: fixture.binding.activationId,
          querySourceId: source.querySourceId,
          encodedArgs: tuple.encoded,
          ...(token === undefined ? {} : { userToken: token }),
        });
      };
      const emptyArgs = encodeTransportTuple([]);
      if (!emptyArgs.ok) throw new Error("empty tuple refused");
      sql.length = 0;
      const identity = await post(host, PROGRAM_SERVER_HOST_PATHS_V1.invoke, {
        activationId: fixture.binding.activationId,
        entryId: fixture.entries.get("who")!,
        encodedArgs: emptyArgs.encoded,
        userToken,
      });
      expect(identity, JSON.stringify({ identity, sql })).toMatchObject({ ok: true });
      expect(decodeOperationResult(identity.encodedResult)).toEqual({
        ok: true,
        value: { id: userId, name: "Ada", email: "ada@example.test" },
      });
      // `currentUser()` stays out of a program query source, signed in or out: no admitted source
      // can read a program query's request identity. What is observable is that the query verifies
      // the program request's assertion as a call does.
      for (const token of [userToken, undefined]) {
        expect(await call("whoReads", [], token)).toMatchObject({
          ok: false,
          error: {
            origin: "refusal",
            code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED",
            reason: "environment-unsupported",
            message: expect.stringContaining("callable currentUser"),
          },
        });
      }
      expect(await call("listTitles", [], userToken)).toMatchObject({ ok: true });
      expect(await call("listTitles", [], "forged")).toMatchObject({
        ok: false,
        error: { origin: "refusal", code: "KST_USER_ASSERTION_INVALID" },
      });
      sql.length = 0;
      // The run is marked as a query: the Worker refuses any write it makes (KST_WRITE_IN_QUERY, user).
      const invoked = vi.spyOn(
        ModuleExecutor.prototype,
        executor === "esm" ? "invoke" : "invokeLinked",
      );
      const read = await call("listTitles", []);
      expect(invoked.mock.calls.map((row) => row[3].query)).toEqual(["listTitles"]);
      invoked.mockRestore();
      expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
      expect(decodeOperationResult(read.encodedResult)).toEqual({
        ok: true,
        value: [{ title: "kept" }],
      });
      expect(sql).toContain("begin isolation level repeatable read read only");
      // Collection reads name the generated table, as collection writes and native queries do.
      expect(sql.some((statement) => /select.+from\s+"task"/isu.test(statement))).toBe(true);
      const before = (await database.query("select id, title from public.task order by id")).rows;
      sql.length = 0;
      const write = await call("writeTitle", ["forbidden"]);
      expect(write, JSON.stringify(write)).toMatchObject({
        ok: false,
        error: {
          origin: "refusal",
          code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED",
          reason: "environment-unsupported",
          repair: {
            id: "rewrite-unsupported-program-form",
            params: { specifier: "src/source.ts#writeTitle" },
          },
        },
      });
      expect(sql.some((statement) => /^\s*(insert|update|delete)\b/iu.test(statement))).toBe(false);
      expect((await database.query("select id, title from public.task order by id")).rows).toEqual(
        before,
      );
      expect(decodeOperationResult((await call("listTitles", [])).encodedResult)).toEqual({
        ok: true,
        value: [{ title: "kept" }],
      });
    },
  );
});
