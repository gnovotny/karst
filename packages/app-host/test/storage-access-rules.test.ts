/**
 * A blob's reads follow the rows that hold it: `GET /storage/<hash>` and `Storage.metadata` on a real
 * host, on both engines. The scenarios are T14 of the Payload access test scenarios.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape } from "@karst/db/shape";
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { makeNowPin } from "../src/serve-helpers.js";
import type { ApplicationStorageReads } from "../src/application-transaction.js";
import {
  applicationTransactionRunnerForHost,
  querySnapshotAttemptForHost,
  ServerHost,
  type HostConfig,
} from "../src/host.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { storageStatementReadClient } from "../src/storage/index.js";
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import { openTestEngineDatabase, type TestEngine } from "./fixtures/test-engine.js";

const TENANT = "storage-access-rules";
const BEARER = "storage-access-rules-bearer";
const SECRET = "storage-access-rules-signing-0000000";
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

const SCHEMA = `collection("team", { name: { type: "text" }, members: { type: "join", collection: "membership", on: "team" } });
collection("membership", { team: { type: "relationship", collection: "team" }, user: { type: "text" } });
collection("contract", { team: { type: "relationship", collection: "team" }, file: { type: "blob" } }, {
  access: { read: { path: "team.members.user", contains: "$userId" }, write: "public" },
});
collection("note", { file: { type: "blob" } });
collection("memo", { ownerId: { type: "text" }, file: { type: "blob" } }, {
  access: { ownerField: "ownerId", read: { field: "ownerId", equals: "$userId" }, write: "public" },
});
collection("payslip", { file: { type: "blob" } }, { access: { read: { role: "staff" }, write: "public" } });
collection("sealed", { file: { type: "blob" } }, { access: { read: "none", write: "public" } });
`;
const MAIN = `"use server";
import { collection, create, remove, update } from "karst/db";
import { asSystem } from "karst/auth";
import { Storage } from "karst/storage";
${SCHEMA}
export async function grant() { return await Storage.grantUpload({ accept: "image/png" }); }
export async function team(input) {
  const row = await create({ collection: "team", data: { name: input.user } });
  await create({ collection: "membership", data: { teamId: row.id, user: input.user } });
  return row.id;
}
export async function contract(input) {
  return (await create({ collection: "contract", data: { teamId: input.team, file: { ref: input.ref } } })).id;
}
export async function note(input) {
  return (await create({ collection: "note", data: { file: { ref: input.ref } } })).id;
}
export async function memo(input) {
  return (await create({ collection: "memo", data: { ownerId: input.ownerId, file: { ref: input.ref } } })).id;
}
export async function payslip(input) {
  return (await create({ collection: "payslip", data: { file: { ref: input.ref } } })).id;
}
export async function sealed(input) {
  return (await create({ collection: "sealed", data: { file: { ref: input.ref } } })).id;
}
export async function dropContract(input) { await remove({ collection: "contract", id: input.id }); return true; }
export async function moveContract(input) {
  await update({ collection: "contract", id: input.id, data: { teamId: input.team } });
  return true;
}
export async function info(input) { return await Storage.metadata({ ref: input.ref }); }
export async function forged(input) {
  const metadata = Storage.metadata;
  return await metadata({ ref: input.ref }, true);
}
export async function forgedBracket(input) {
  return await Storage["metadata"]({ ref: input.ref }, true);
}
export async function forgedCall(input) {
  return await Storage.metadata.call(undefined, { ref: input.ref }, true);
}
export async function forgedApply(input) {
  return await Storage.metadata.apply(undefined, [{ ref: input.ref }, true]);
}
export async function forgedBind(input) {
  const bound = await Storage.metadata.bind(undefined, { ref: input.ref }, true);
  return await bound();
}
export async function forgedReflect(input) {
  return await Reflect.apply(Storage.metadata, undefined, [{ ref: input.ref }, true]);
}
export async function forgedInheritedCall(input) {
  const inherited = (function () {}).call;
  return await inherited.call(Storage.metadata, undefined, { ref: input.ref }, true);
}
export async function systemInfo(input) {
  return await asSystem(() => Storage.metadata({ ref: input.ref }));
}
export async function afterSystem(input) {
  await asSystem(() => Storage.metadata({ ref: input.ref }));
  return await Storage.metadata({ ref: input.ref });
}
export async function attachNoteAndRead(input) {
  await create({ collection: "note", data: { file: { ref: input.ref } } });
  return await Storage.metadata({ ref: input.ref });
}
export async function attachSealedAndRead(input) {
  await create({ collection: "sealed", data: { file: { ref: input.ref } } });
  return await Storage.metadata({ ref: input.ref });
}
`;
// Imports no database, so its `Storage.metadata` runs outside an application transaction.
const PLAIN = `"use server";
import { asSystem } from "karst/auth";
import { Storage } from "karst/storage";
export async function plainInfo(input) { return await Storage.metadata({ ref: input.ref }); }
export async function plainSystemInfo(input) {
  return await asSystem(() => Storage.metadata({ ref: input.ref }));
}
`;
const PROGRAM = `import { create } from "karst/db";
import { Storage } from "karst/storage";
export async function programInfo(ref) { "use server"; return await Storage.metadata({ ref }); }
export async function programAttachNoteAndRead(ref) {
  "use server";
  await create({ collection: "note", data: { file: { ref } } });
  return await Storage.metadata({ ref });
}
export async function programAttachSealedAndRead(ref) {
  "use server";
  await create({ collection: "sealed", data: { file: { ref } } });
  return await Storage.metadata({ ref });
}
`;
const FILES = [
  { path: "app/main.ts", source: MAIN },
  { path: "app/plain.ts", source: PLAIN },
];

let artifact: VersionArtifact;
const stagedProject = deriveProject(FILES);

async function buildArtifact(): Promise<VersionArtifact> {
  const project = await stagedProject;
  const file = project.files.find((entry) => entry.path === "app/main.ts")!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
}

beforeAll(async () => {
  artifact = await buildArtifact();
}, 120_000);

const signer = createUserAssertionSigner(TENANT);
const token = (sub: string, roles: readonly string[] = []) =>
  signer.mint(
    {
      sub,
      sid: `session-${sub}`,
      name: sub,
      email: `${sub}@example.test`,
      platformRole: null,
      roles: [...roles],
    },
    NOW,
  );

type Caller = string | null;

interface Stack {
  readonly close: () => Promise<void>;
  readonly route: (
    path: string,
    payload: Record<string, unknown>,
    caller?: Caller,
  ) => Promise<{ readonly status: number; readonly body: any }>;
  /** A fresh object, pending until a row attaches it. */
  readonly upload: () => Promise<string>;
  readonly serve: (
    ref: string,
    caller?: Caller,
    init?: { readonly method?: string; readonly headers?: Record<string, string> },
  ) => Promise<Response>;
  readonly invokeProgram: (name: string, args: readonly unknown[], caller: Caller) => Promise<any>;
  /** The operation lane's `Storage.metadata`, signed out, with the reads `lane` hands it. */
  readonly operationMetadata: (
    lane: OperationLane,
    ref: string,
    system?: boolean,
  ) => Promise<unknown>;
}

type OperationLane = "no transaction" | "invocation attempt" | "query snapshot";

async function openStack(engine: TestEngine, authEnabled: boolean): Promise<Stack> {
  const root = await mkdtemp(join(tmpdir(), "karst-storage-access-rules-"));
  const database = await openTestEngineDatabase(engine, { hostTables: true });
  await createShapeDatabaseTransactionBinding(
    database.port,
    projectShape(artifact.entities ?? []),
  ).bootstrap();
  const signing = new MemorySigningKeyStore();
  await signing.insertJwk(await generateKeyRow("ES256", SECRET, NOW, null));
  const image = await new FsArtifactStore(root).publish(artifact);
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: {} as HostConfig["pg"],
    authToken: BEARER,
    applicationDatabasePort: database.port,
    ...(engine === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
    nowSource: () => NOW,
    budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    storageEnabled: true,
    storageDatabase: database.hostPort,
    storageReadClient: storageStatementReadClient(database.hostPort),
    storageSigning: { store: signing, secret: SECRET },
    storageNewJti: () => globalThis.crypto.randomUUID(),
    storageQuota: QUOTA,
    ...(authEnabled ? { userAssertion: createUserAssertionVerifier(signer.verification) } : {}),
  });
  await host.listen();
  await host.activate(artifact.v);
  const origin = `http://127.0.0.1:${host.port()}`;
  const identity = (caller: Caller | undefined): Record<string, string> =>
    authEnabled && caller !== null && caller !== undefined ? { "x-karst-user": caller } : {};
  const route: Stack["route"] = async (path, payload, caller) => {
    const response = await fetch(`${origin}/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${BEARER}`,
        "content-type": "application/json",
        ...identity(caller),
      },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  };
  let uploads = 0;
  const upload: Stack["upload"] = async () => {
    const grant = await route("app/main.ts/grant", {}, null);
    expect(grant.body, "grant").toMatchObject({ ok: true });
    uploads += 1;
    const bytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(`${engine}-${authEnabled}-${uploads}`),
    ]);
    const response = await fetch(`${origin}/storage`, {
      method: "POST",
      headers: { "x-karst-grant": grant.body.value, "content-type": "image/png" },
      body: bytes,
    });
    const body = await response.json();
    expect(body, "upload").toMatchObject({ ok: true });
    return body.value.ref;
  };
  let programEntries: { readonly activationId: string; entryId(name: string): string } | undefined;
  const program = async () => {
    if (programEntries !== undefined) return programEntries;
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: image,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    const fixture = await programServerSuccessor({
      selected,
      appFiles: FILES,
      programPath: "program/files.ts",
      programSource: PROGRAM,
      live: [],
    });
    const activation = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.activate}`, {
      method: "POST",
      headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/octet-stream" },
      body: Buffer.from(fixture.bytes),
    });
    expect(await activation.json(), "program activation").toMatchObject({ ok: true });
    programEntries = {
      activationId: fixture.binding.activationId,
      entryId: (name) => fixture.entries.get(name)!,
    };
    return programEntries;
  };
  return {
    close: async () => {
      await host.close();
      await database.close();
      await rm(root, { recursive: true, force: true });
    },
    route,
    upload,
    operationMetadata: async (lane, ref, system = false) => {
      const serving = host.operationServingAuthority();
      const pinned = serving.pin();
      const metadata = (reads?: ApplicationStorageReads): Promise<unknown> => {
        const storage = serving.storageFor!({
          route: pinned.artifact.routes.find(({ path }) => path === "app/main.ts/info")!,
          nowPin: makeNowPin(() => NOW),
          query: lane === "query snapshot",
          image: pinned,
          me: null,
          ...(reads === undefined ? {} : { reads }),
        })!;
        return (
          storage.capability as { metadata: (ref: unknown, system: boolean) => Promise<unknown> }
        ).metadata({ ref }, system);
      };
      try {
        if (lane === "no transaction") return await metadata();
        if (lane === "invocation attempt") {
          const runner = applicationTransactionRunnerForHost(host, pinned.releaseImageId)!;
          return await runner.transaction((transaction) => metadata(transaction));
        }
        const attempt = querySnapshotAttemptForHost(host, pinned.releaseImageId)!;
        const { value } = await attempt.transactQuerySnapshotAttempt((ops) =>
          metadata(ops.storageReads),
        );
        return value;
      } finally {
        pinned.release();
      }
    },
    serve: (ref, caller, init) =>
      fetch(`${origin}/storage/${ref}`, {
        method: init?.method ?? "GET",
        headers: { ...identity(caller), ...init?.headers },
      }),
    invokeProgram: async (name, args, caller) => {
      const entries = await program();
      const tuple = encodeTransportTuple([...args]);
      if (!tuple.ok) throw new Error(tuple.failure.reason);
      const response = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.invoke}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${BEARER}`,
          "content-type": "application/json",
          ...identity(caller),
        },
        body: JSON.stringify({
          activationId: entries.activationId,
          entryId: entries.entryId(name),
          encodedArgs: tuple.encoded,
          ...(authEnabled && caller !== null ? { userToken: caller } : {}),
        }),
      });
      return await response.json();
    },
  };
}

const main = (name: string) => `app/main.ts/${name}`;
const plain = (name: string) => `app/plain.ts/${name}`;
const REFUSED = { ok: false, code: "KST_STORAGE_ACCESS_DENIED" };

describe.each(["sqlite", "pglite"] as const)("storage access rules on %s", (engine) => {
  describe("with auth enabled", () => {
    const ada = token("ada");
    const bob = token("bob");
    const carol = token("carol");
    const staff = token("sam", ["staff"]);
    let stack: Stack;
    let teamOfAda: string;
    let teamOfBob: string;

    const value = async (path: string, payload: Record<string, unknown>, caller: Caller = null) => {
      const { status, body } = await stack.route(path, payload, caller);
      expect({ path, status, body }).toMatchObject({ status: 200, body: { ok: true } });
      return body.value;
    };
    const contract = (team: string, ref: string): Promise<string> =>
      value(main("contract"), { team, ref });
    const status = async (ref: string, caller: Caller, init?: Parameters<Stack["serve"]>[2]) =>
      (await stack.serve(ref, caller, init)).status;

    beforeAll(async () => {
      stack = await openStack(engine, true);
      teamOfAda = await value(main("team"), { user: "ada" });
      teamOfBob = await value(main("team"), { user: "bob" });
    }, 120_000);
    afterAll(() => stack.close());

    it("serves a blob on a readable row, refuses a hidden one, and passes a no-rule row", async () => {
      const ref = await stack.upload();
      await contract(teamOfAda, ref);
      expect(await status(ref, ada)).toBe(200);
      const hidden = await stack.serve(ref, bob);
      expect(hidden.status).toBe(403);
      expect(await hidden.json()).toMatchObject({
        ok: false,
        reason: "forbidden",
        code: "KST_STORAGE_ACCESS_DENIED",
        fault: "user",
      });
      expect(await status(ref, null)).toBe(403);

      const open = await stack.upload();
      await value(main("note"), { ref: open });
      for (const caller of [ada, bob, null]) expect(await status(open, caller)).toBe(200);
    });

    it("takes the first readable row across several references", async () => {
      const ref = await stack.upload();
      await contract(teamOfAda, ref);
      await contract(teamOfBob, ref);
      expect(await status(ref, ada)).toBe(200);
      expect(await status(ref, bob)).toBe(200);
      expect(await status(ref, carol)).toBe(403);
      expect(await status(ref, null)).toBe(403);
    });

    it("refuses once the last readable reference goes, with no cache", async () => {
      const ref = await stack.upload();
      const first = await contract(teamOfAda, ref);
      const second = await contract(teamOfAda, ref);
      await contract(teamOfBob, ref);
      const served = await stack.serve(ref, ada);
      expect(served.status).toBe(200);
      expect(served.headers.get("cache-control")).toBe("private,no-store");

      await value(main("dropContract"), { id: first }, ada);
      expect(await status(ref, ada)).toBe(200);
      await value(main("moveContract"), { id: second, team: teamOfBob }, ada);
      expect(await status(ref, ada)).toBe(403);
      expect(await status(ref, bob)).toBe(200);
    });

    it("reads a field rule, a role rule and a constant rule on the host", async () => {
      const owned = await stack.upload();
      await value(main("memo"), { ownerId: "ada", ref: owned }, ada);
      expect(await status(owned, ada)).toBe(200);
      expect(await status(owned, bob)).toBe(403);
      expect(await status(owned, null)).toBe(403);

      const slip = await stack.upload();
      await value(main("payslip"), { ref: slip });
      expect(await status(slip, staff)).toBe(200);
      expect(await status(slip, ada)).toBe(403);

      const closed = await stack.upload();
      await value(main("sealed"), { ref: closed });
      expect(await status(closed, staff)).toBe(403);
    });

    it("refuses a conditional request and HEAD on a hidden blob, never 304", async () => {
      const ref = await stack.upload();
      await contract(teamOfBob, ref);
      expect(await status(ref, ada, { headers: { "if-none-match": "*" } })).toBe(403);
      expect(await status(ref, ada, { headers: { "if-none-match": `"${ref}"` } })).toBe(403);
      expect(await status(ref, ada, { method: "HEAD" })).toBe(403);
      expect(await status(ref, bob, { headers: { "if-none-match": "*" } })).toBe(304);
    });

    it("answers metadata with no uploader, on a fresh upload, for anyone", async () => {
      const ref = await stack.upload();
      for (const caller of [ada, null]) {
        expect(await value(main("info"), { ref }, caller)).toEqual({
          size: expect.any(Number),
          contentType: "image/png",
          state: "pending",
        });
      }
      expect(await value(plain("plainInfo"), { ref }, ada)).toMatchObject({ state: "pending" });
    });

    it("refuses metadata only when references exist and none is readable", async () => {
      const hidden = await stack.upload();
      await contract(teamOfBob, hidden);
      for (const path of [main("info"), plain("plainInfo")]) {
        expect((await stack.route(path, { ref: hidden }, ada)).body).toMatchObject(REFUSED);
        expect((await stack.route(path, { ref: hidden }, null)).body).toMatchObject(REFUSED);
        expect(await value(path, { ref: hidden }, bob)).toMatchObject({ state: "attached" });
      }

      const shared = await stack.upload();
      await contract(teamOfBob, shared);
      await contract(teamOfAda, shared);
      expect(await value(main("info"), { ref: shared }, ada)).toMatchObject({ state: "attached" });
      expect((await stack.route(main("info"), { ref: shared }, carol)).body).toMatchObject(REFUSED);

      const open = await stack.upload();
      await value(main("note"), { ref: open });
      expect(await value(main("info"), { ref: open }, carol)).toMatchObject({ state: "attached" });
    });

    // Each lane reads inside its own session; a read beside it would wait on a one-session engine.
    it.each(["no transaction", "invocation attempt", "query snapshot"] as const)(
      "applies the same rule to the operation lane's Storage, reading through %s",
      async (lane) => {
        const hidden = await stack.upload();
        await contract(teamOfBob, hidden);
        await expect(stack.operationMetadata(lane, hidden)).rejects.toMatchObject({
          code: "KST_STORAGE_ACCESS_DENIED",
        });
        await expect(stack.operationMetadata(lane, hidden, true)).resolves.toMatchObject({
          state: "attached",
        });
        const fresh = await stack.upload();
        await expect(stack.operationMetadata(lane, fresh)).resolves.toMatchObject({
          state: "pending",
        });
        await value(main("note"), { ref: fresh });
        await expect(stack.operationMetadata(lane, fresh)).resolves.toMatchObject({
          state: "attached",
        });
      },
    );

    it("answers a hidden blob under asSystem, per call, and an authored argument does not", async () => {
      const ref = await stack.upload();
      await contract(teamOfBob, ref);
      for (const path of [main("systemInfo"), plain("plainSystemInfo")]) {
        expect(await value(path, { ref }, ada)).toMatchObject({ state: "attached" });
        expect(await value(path, { ref }, null)).toMatchObject({ state: "attached" });
      }
      expect((await stack.route(main("afterSystem"), { ref }, ada)).body).toMatchObject(REFUSED);
      expect((await stack.route(main("forged"), { ref }, ada)).body).toMatchObject(REFUSED);
    });

    // A second argument that arrives is replaced; a member past `metadata` is not the capability at all.
    it.each([
      ["a stored reference", "forged", "KST_STORAGE_ACCESS_DENIED"],
      ["a computed member", "forgedBracket", "KST_STORAGE_ACCESS_DENIED"],
      ["Reflect.apply", "forgedReflect", "KST_STORAGE_ACCESS_DENIED"],
      ["an inherited call", "forgedInheritedCall", "KST_STORAGE_ACCESS_DENIED"],
      ["call", "forgedCall", "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS"],
      ["apply", "forgedApply", "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS"],
      ["bind", "forgedBind", "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS"],
    ])("sets no system flag through %s", async (_shape, name, code) => {
      const ref = await stack.upload();
      await contract(teamOfBob, ref);
      const { body } = await stack.route(main(name), { ref }, ada);
      expect(body, JSON.stringify(body)).toMatchObject({ ok: false, code });
    });

    it("reads inside the request's transaction, so a reference it just wrote counts", async () => {
      const ref = await stack.upload();
      expect(await value(main("attachNoteAndRead"), { ref }, ada)).toMatchObject({
        state: "attached",
      });

      // Read outside the transaction, this reference would not exist yet and the answer would pass.
      const hidden = await stack.upload();
      const refused = await stack.route(main("attachSealedAndRead"), { ref: hidden }, ada);
      expect(refused.body).toMatchObject(REFUSED);
      expect(await value(main("info"), { ref: hidden }, ada)).toMatchObject({ state: "pending" });
    });

    it("runs a program's metadata as its caller", async () => {
      const ref = await stack.upload();
      await contract(teamOfAda, ref);
      const readable = await stack.invokeProgram("programInfo", [ref], ada);
      expect(readable, JSON.stringify(readable)).toMatchObject({ ok: true });
      const decoded = decodeOperationResult(readable.encodedResult);
      expect(decoded).toMatchObject({ ok: true, value: { state: "attached" } });
      expect(await stack.invokeProgram("programInfo", [ref], bob)).toMatchObject({ ok: false });
    });

    it("reads a program's metadata inside its transaction, so a reference it just wrote counts", async () => {
      const ref = await stack.upload();
      const attached = await stack.invokeProgram("programAttachNoteAndRead", [ref], ada);
      expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true });
      expect(decodeOperationResult(attached.encodedResult)).toMatchObject({
        ok: true,
        value: { state: "attached" },
      });

      const hidden = await stack.upload();
      expect(await stack.invokeProgram("programAttachSealedAndRead", [hidden], ada)).toMatchObject({
        ok: false,
      });
      expect(await value(main("info"), { ref: hidden }, ada)).toMatchObject({ state: "pending" });
    });

    // FILE / LEDGER HRD-425: attach takes any hash whose object exists, so a writer holding one passes
    // the membrane through their own row. This pins today's answer, which closing the row changes.
    it("lets a holder of a hash attach it to a row they can read", async () => {
      const ref = await stack.upload();
      await contract(teamOfBob, ref);
      expect(await status(ref, ada)).toBe(403);
      await value(main("note"), { ref }, ada);
      expect(await status(ref, ada)).toBe(200);
    });

    // FILE / COMMENT at `handleStorageServeHash`: both answers need the 256-bit hash or the bytes.
    it("tells an unknown object from a hidden one", async () => {
      const ref = await stack.upload();
      await contract(teamOfBob, ref);
      expect(await status(ref, ada)).toBe(403);
      expect(await status(`sha256-${"0".repeat(64)}`, ada)).toBe(404);
    });
  });

  describe("with auth disabled", () => {
    let stack: Stack;
    beforeAll(async () => {
      stack = await openStack(engine, false);
    }, 120_000);
    afterAll(() => stack.close());

    it("reads no rule on `/storage` or metadata", async () => {
      const teamRow = await stack.route(main("team"), { user: "ada" });
      expect(teamRow.body).toMatchObject({ ok: true });
      const ref = await stack.upload();
      expect(
        (await stack.route(main("contract"), { team: teamRow.body.value, ref })).body,
      ).toMatchObject({ ok: true });
      expect((await stack.serve(ref)).status).toBe(200);
      for (const path of [main("info"), plain("plainInfo")]) {
        expect((await stack.route(path, { ref })).body).toMatchObject({
          ok: true,
          value: { state: "attached" },
        });
      }
    });

    it("keeps a blob on a row with a constant false rule readable", async () => {
      const ref = await stack.upload();
      expect((await stack.route(main("sealed"), { ref })).body).toMatchObject({ ok: true });
      expect((await stack.serve(ref)).status).toBe(200);
    });
  });
});
