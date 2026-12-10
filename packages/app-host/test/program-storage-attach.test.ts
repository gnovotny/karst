/**
 * Program grant → real HTTP upload → transactional blob attach, with auth enabled and disabled; and
 * the writes a create or edit form's file submit ends in: a create holding `{ ref, name }`, refused
 * or saved, and an update replacing it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { encodeTransportTuple, decodeOperationResult } from "@karst/server-operation";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import { createPgDatabasePort } from "../src/database-port.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import { renderApprovedKitBootstrap } from "../../db/src/shape/kit-diff.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import { PROGRAM_SERVER_HOST_PATHS_V1 } from "../src/program-server-host-protocol.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

const SOURCE = `"use server";
import { collection, create } from "karst/db";
import { Storage } from "karst/storage";
const Assets = collection("assets", { label: { type: "text", required: true }, file: { type: "blob" } });
export async function seed() { return await create({ collection: "assets", data: { label: "Original" } }); }
export async function appGrant() { return await Storage.grantUpload({ accept: "image/png" }); }
`;
const PROGRAM = `import { create, update } from "karst/db";
import { Storage } from "karst/storage";
export async function grant() { "use server"; return await Storage.grantUpload({ accept: "image/png" }); }
export async function attach(id: string, file: { ref: string; name?: string }) {
  "use server";
  await update({ collection: "assets", id, data: { file } });
}
export async function createRecord(data: Readonly<Record<string, unknown>>) {
  "use server";
  await create({ collection: "assets", data: data as never });
}
export async function updateRecord(id: string, data: Readonly<Record<string, unknown>>) {
  "use server";
  await update({ collection: "assets", id, data: data as never });
}
export async function failingAttach(id: string, file: { ref: string; name?: string }) {
  "use server";
  await update({ collection: "assets", id, data: { file } });
  throw new Error("Attach failed after the write");
}
`;
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it.each([false, true])(
  "a program attach commits references and a failed replacement rolls back with authEnabled=%s",
  async (authEnabled) => {
    const tenant = "program-storage-attach",
      bearer = "program-storage-attach-bearer",
      secret = "program-storage-attach-signing-0000";
    const now = 1_700_000_000_000;
    const root = await mkdtemp(join(tmpdir(), "karst-program-storage-attach-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const database = await openPostgresTestDatabase();
    cleanup.push(() => database.close());
    const project = await deriveProject([{ path: "app/main.ts", source: SOURCE }]);
    const published = await buildPartitionedVersionArtifact({
      project,
      tenantId: tenant,
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: project.files[0]!.imports, modulePath: "app/main.ts" },
    });
    const projection = projectShape(published.entities ?? []);
    await database.exec(
      renderKarstMetadataDdl() +
        "\n" +
        (await renderApprovedKitBootstrap(projection)) +
        "\n" +
        STORAGE_DDL,
    );
    const signing = new MemorySigningKeyStore();
    const key = await generateKeyRow("ES256", secret, now, null);
    await signing.insertJwk(key);
    const assertion = createUserAssertionSigner(tenant);
    const userToken = assertion.mint(
      {
        sub: "ada",
        sid: "session-ada",
        name: "Ada",
        email: "ada@example.test",
        platformRole: null,
        roles: [],
      },
      now,
    );
    const host = new ServerHost({
      tenantId: tenant,
      artifactRoot: root,
      port: 0,
      pg: database.config,
      authToken: bearer,
      applicationDatabasePort: database.port(),
      nowSource: () => now,
      budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
      storageEnabled: true,
      storageDatabase: createPgDatabasePort(database.pool, {
        hostWritten: true,
      }),
      storageSigning: { store: signing, secret },
      storageNewJti: () => globalThis.crypto.randomUUID(),
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      storageQuota: {
        maxBytes: 1_000_000n,
        maxObjects: 100n,
        maxFileBytes: 1_000_000,
        pendingFraction: 0.5,
        pendingTtlMs: 86400000,
        orphanGraceMs: 604800000,
        grantTtlMs: 60000,
      },
      ...(authEnabled
        ? { userAssertion: createUserAssertionVerifier(assertion.verification) }
        : {}),
    });
    cleanup.push(() => host.close());
    const artifactStore = new FsArtifactStore(root);
    const image = await artifactStore.publish(published);
    const selected = await admitSelectedArtifactForServing({
      artifact: published,
      authority: {
        releaseImageId: image,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    await host.listen();
    await host.activate(published.v);
    const origin = `http://127.0.0.1:${host.port()}`;
    const headers = {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      ...(authEnabled ? { "x-karst-user": userToken } : {}),
    };
    const seed = await fetch(`${origin}/app/main.ts/seed`, { method: "POST", headers, body: "{}" });
    const seeded = await seed.json();
    expect(seeded, JSON.stringify(seeded)).toMatchObject({
      ok: true,
      value: { id: expect.any(String), file: null },
    });
    const id: string = seeded.value.id;
    const fixture = await programServerSuccessor({
      selected,
      appFiles: [{ path: "app/main.ts", source: SOURCE }],
      programPath: "program/files.ts",
      programSource: PROGRAM,
      live: [],
    });
    const activation = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.activate}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/octet-stream" },
      body: Buffer.from(fixture.bytes),
    });
    expect(await activation.json()).toMatchObject({ ok: true });
    const invoke = async (name: string, args: unknown[] = []) => {
      const tuple = encodeTransportTuple(args);
      if (!tuple.ok) throw new Error(tuple.failure.reason);
      const response = await fetch(`${origin}${PROGRAM_SERVER_HOST_PATHS_V1.invoke}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          activationId: fixture.binding.activationId,
          entryId: fixture.entries.get(name),
          encodedArgs: tuple.encoded,
          ...(authEnabled ? { userToken } : {}),
        }),
      });
      return await response.json();
    };
    const upload = async (): Promise<string> => {
      const grant = await invoke("grant");
      expect(grant).toMatchObject({ ok: true });
      const token = decodeOperationResult(grant.encodedResult);
      if (!token.ok || typeof token.value !== "string") throw new Error("Missing grant");
      const bytes = new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        ...new TextEncoder().encode(globalThis.crypto.randomUUID()),
      ]);
      const response = await fetch(`${origin}/storage`, {
        method: "POST",
        headers: {
          "x-karst-grant": token.value,
          "content-type": "image/png",
          "x-karst-filename": "photo.png",
          ...(authEnabled ? { "x-karst-user": userToken } : {}),
        },
        body: Buffer.from(bytes),
      });
      const body = await response.json();
      expect({ status: response.status, body }).toMatchObject({ status: 200, body: { ok: true } });
      return body.value.ref;
    };
    const state = async (hash: string) =>
      (await database.query("select state from karst.storage_object where hash=$1", [hash])).rows[0]
        ?.state;
    const first = await upload();
    expect(await state(first)).toBe("pending");
    expect(await invoke("attach", [id, { ref: first, name: "first.png" }])).toMatchObject({
      ok: true,
    });
    expect(await state(first)).toBe("attached");
    expect(
      (await database.query('select hash, "rowId", field from karst.storage_ref')).rows,
    ).toEqual([{ hash: first, rowId: id, field: "file" }]);
    const second = await upload();
    expect(await state(second)).toBe("pending");
    expect(
      await invoke("failingAttach", [id, { ref: second, name: "replacement.png" }]),
    ).toMatchObject({ ok: false });
    expect(await state(second)).toBe("pending");
    expect(await state(first)).toBe("attached");
    expect((await database.query("select file from assets where id=$1", [id])).rows).toEqual([
      { file: { ref: first, name: "first.png" } },
    ]);
    expect((await database.query("select hash from karst.storage_ref")).rows).toEqual([
      { hash: first },
    ]);
    expect(await invoke("attach", [globalThis.crypto.randomUUID(), { ref: second }])).toMatchObject(
      { ok: false, error: { message: "KST_WRITE_TARGET_STALE: record-not-found" } },
    );
    expect(await state(second)).toBe("pending");

    // A create form's submit: upload, then create.
    const chosen = await upload();
    expect(await state(chosen)).toBe("pending");
    const rows = async () =>
      (await database.query("select label, file from assets order by label")).rows;
    // A refused create after the upload writes no row and leaves the object pending.
    expect(
      await invoke("createRecord", [{ file: { ref: chosen, name: "receipt.png" } }]),
    ).toMatchObject({ ok: false, error: { message: 'required field "label" missing' } });
    expect(await state(chosen)).toBe("pending");
    expect(await rows()).toEqual([{ label: "Original", file: { ref: first, name: "first.png" } }]);
    // The retry creates the row, which attaches the object.
    expect(
      await invoke("createRecord", [
        { label: "Receipt", file: { ref: chosen, name: "receipt.png" } },
      ]),
    ).toMatchObject({ ok: true });
    expect(await state(chosen)).toBe("attached");
    const created: string = (await database.query("select id from assets where label = 'Receipt'"))
      .rows[0].id;
    // The edit form's replacement attaches the new object and orphans the old one.
    const replacement = await upload();
    expect(
      await invoke("updateRecord", [
        created,
        { label: "Receipt", file: { ref: replacement, name: "receipt-2.png" } },
      ]),
    ).toMatchObject({ ok: true });
    expect(await state(replacement)).toBe("attached");
    expect(await state(chosen)).toBe("orphaned");
    expect(await rows()).toEqual([
      { label: "Original", file: { ref: first, name: "first.png" } },
      { label: "Receipt", file: { ref: replacement, name: "receipt-2.png" } },
    ]);
  },
  120_000,
);
