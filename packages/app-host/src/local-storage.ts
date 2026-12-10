import { randomToken } from "@karst/crypto";
import { constants } from "node:fs";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  generateKeyRow,
  importPrivateKey,
  MemorySigningKeyStore,
  type JwkRow,
} from "./storage/signing-key.js";
import { nodeOwnedDirectory } from "@karst/os/node";
import type { HostConfig } from "./host.js";

/** HUMAN-selected disposable-local quotas; the general host still requires explicit limits. */
export const LOCAL_STORAGE_QUOTA = Object.freeze({
  maxBytes: 100_000_000n,
  maxObjects: 100_000n,
  maxFileBytes: 10_000_000,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  pendingFraction: 0.5,
  grantTtlMs: 300_000,
});

/** Project-owned signing material survives application-host replacement. No user is created. */
export async function localStorageConfiguration(
  projectRoot: string,
): Promise<
  Pick<
    HostConfig,
    "storageEnabled" | "storageQuota" | "storageSigning" | "storageNewJti" | "nowSource"
  >
> {
  const directory = join(projectRoot, ".karst", "storage");
  const path = join(directory, "signing.json");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let bytes: string;
  try {
    bytes = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const secret = randomToken(32, "hex");
    const key = await generateKeyRow("EdDSA", secret, Date.now(), null);
    const temporaryName = `.${globalThis.crypto.randomUUID()}.tmp`;
    const temporary = join(directory, temporaryName);
    const directoryHandle = await nodeOwnedDirectory.openPath(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    let moved = false;
    try {
      try {
        await writeFile(temporary, JSON.stringify({ revision: 1, secret, key }), {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
        // Native publication links; browser publication locks and renames the complete file.
        try {
          moved =
            (await nodeOwnedDirectory.publishNoReplace(
              directoryHandle,
              temporaryName,
              "signing.json",
            )) === "moved";
        } catch (publishError) {
          if ((publishError as NodeJS.ErrnoException).code !== "EEXIST") throw publishError;
        }
      } finally {
        if (!moved) await unlink(temporary);
      }
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
    bytes = await readFile(path, "utf8");
  }
  // Corrupt credentials are a refusal, never an implicit key rotation that invalidates grants.
  let secret: string;
  let key: JwkRow;
  try {
    const row = JSON.parse(bytes);
    if (
      row.revision !== 1 ||
      typeof row.secret !== "string" ||
      !/^[a-f0-9]{64}$/u.test(row.secret) ||
      row.key?.alg !== "EdDSA" ||
      typeof row.key.id !== "string" ||
      typeof row.key.publicKey !== "string" ||
      typeof row.key.privateKey !== "string" ||
      !Number.isSafeInteger(row.key.createdAt) ||
      row.key.expiresAt !== null
    )
      throw new Error();
    secret = row.secret;
    key = row.key;
    await importPrivateKey(key, secret);
  } catch {
    throw Object.assign(
      new Error("KST_STORAGE_PROVIDER_INCONSISTENT: local storage signing material is invalid"),
      {
        code: "KST_STORAGE_PROVIDER_INCONSISTENT",
        fault: "system",
        repair: { id: "report-system-fault" },
      },
    );
  }
  const store = new MemorySigningKeyStore();
  await store.insertJwk(key);
  return {
    storageEnabled: true,
    storageQuota: LOCAL_STORAGE_QUOTA,
    storageSigning: { store, secret },
    storageNewJti: () => globalThis.crypto.randomUUID(),
    nowSource: Date.now,
  };
}
