/** Atomic, durable Pi recovery files: the source-target invocation identity is written through these. */
import { randomToken } from "@karst/crypto";
import { constants } from "node:fs";
import { open, rename, unlink, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";

import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeOwnedDirectory } from "@karst/os/node";

const PI_SOURCE_RECOVERY_RECORD_MODE = 0o600;
const PI_SOURCE_RECOVERY_RECORD_MAX_BYTES = 65_536;

const ENCODER = new TextEncoder();

type PiSourceRecoveryRecordFailureReason = "malformed" | "oversized";

class PiSourceRecoveryRecordError extends Error {
  constructor(
    readonly reason: PiSourceRecoveryRecordFailureReason,
    detail: string,
    options: { readonly cause?: unknown } = {},
  ) {
    super(
      `pi-source-recovery-record: ${reason}: ${detail}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "PiSourceRecoveryRecordError";
  }
}

function fail(reason: PiSourceRecoveryRecordFailureReason, detail: string): never {
  throw new PiSourceRecoveryRecordError(reason, detail);
}

function errorCode(error: unknown): string | undefined {
  return error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { readonly code?: unknown }).code === "string"
    ? (error as { readonly code: string }).code
    : undefined;
}

function ownPath(path: unknown): string {
  if (typeof path !== "string" || path.trim().length === 0 || path.includes("\0")) {
    fail("malformed", "recovery record path is invalid");
  }
  return path;
}

export interface PiSourceRecoveryFileHandle {
  writeFile(data: string): Promise<void>;
  chmod(mode: number): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface PiSourceRecoveryFileSystem {
  open(path: string, flags: "r" | "wx", mode?: number): Promise<PiSourceRecoveryFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

function recoveryFileHandle(file: FileHandle): PiSourceRecoveryFileHandle {
  return {
    async writeFile(data) {
      await file.writeFile(data);
    },
    async chmod(mode) {
      await file.chmod(mode);
    },
    async sync() {
      await file.sync();
    },
    async close() {
      await file.close();
    },
  };
}

export const nodePiSourceRecoveryFileSystem: PiSourceRecoveryFileSystem = {
  async open(path, flags, mode) {
    return recoveryFileHandle(
      mode === undefined ? await open(path, flags) : await open(path, flags, mode),
    );
  },
  rename,
  unlink,
};

/**
 * Browser runtime filesystem: directory handles come from `nodeOwnedDirectory`, which the
 * browser image aliases to its own implementation. Record file bytes still sync before the rename;
 * storage-backed folders commit on each call.
 */
export const sandboxPiSourceRecoveryFileSystem: PiSourceRecoveryFileSystem = {
  async open(path, flags, mode) {
    if (flags === "r") {
      return recoveryFileHandle(
        await nodeOwnedDirectory.openPath(path, constants.O_RDONLY | constants.O_DIRECTORY),
      );
    }
    return nodePiSourceRecoveryFileSystem.open(path, flags, mode);
  },
  rename,
  unlink,
};

/** The sandbox variant only under the browser-runtime profile; Node keeps strict directory fsync. */
export function piSourceRecoveryFileSystemForProfile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PiSourceRecoveryFileSystem {
  return readValidatedBrowserRuntimeProfile(env) === undefined
    ? nodePiSourceRecoveryFileSystem
    : sandboxPiSourceRecoveryFileSystem;
}

export class PiSourceRecoveryDurabilityError extends Error {
  readonly outcome = "durable-but-unconfirmed" as const;

  constructor(detail: string, options: { readonly cause?: unknown } = {}) {
    super(
      `pi-source-recovery-record: durable-but-unconfirmed: ${detail}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "PiSourceRecoveryDurabilityError";
  }
}

async function syncParentDirectory(
  path: string,
  fileSystem: PiSourceRecoveryFileSystem,
): Promise<void> {
  const directory = await fileSystem.open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function unconfirmedParentDurability(error: unknown, detail: string): never {
  throw error instanceof PiSourceRecoveryDurabilityError
    ? error
    : new PiSourceRecoveryDurabilityError(detail, { cause: error });
}

/** Atomically replace `pathValue` with `content` and make the rename durable. */
export async function persistPiRecoveryJson(
  pathValue: string,
  content: string,
  fileSystem: PiSourceRecoveryFileSystem = nodePiSourceRecoveryFileSystem,
): Promise<void> {
  const path = ownPath(pathValue);
  if (ENCODER.encode(content).byteLength > PI_SOURCE_RECOVERY_RECORD_MAX_BYTES) {
    fail("oversized", "recovery record exceeds the retained size bound");
  }
  const temporary = `${path}.${randomToken(8, "hex")}.tmp`;
  let file: PiSourceRecoveryFileHandle | undefined;
  let renamed = false;
  try {
    file = await fileSystem.open(temporary, "wx", PI_SOURCE_RECOVERY_RECORD_MODE);
    await file.writeFile(content);
    await file.chmod(PI_SOURCE_RECOVERY_RECORD_MODE);
    await file.sync();
    await file.close();
    file = undefined;
    await fileSystem.rename(temporary, path);
    renamed = true;
    await syncParentDirectory(path, fileSystem);
  } catch (error) {
    if (file !== undefined) {
      await file.close().catch(() => undefined);
    }
    if (!renamed) {
      await fileSystem.unlink(temporary).catch(() => undefined);
      throw error;
    }
    unconfirmedParentDurability(error, "parent directory fsync failed");
  }
}

export async function clearPiSourceRecoveryRecord(
  pathValue: string,
  fileSystem: PiSourceRecoveryFileSystem = nodePiSourceRecoveryFileSystem,
): Promise<void> {
  const path = ownPath(pathValue);
  try {
    await fileSystem.unlink(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      try {
        await syncParentDirectory(path, fileSystem);
      } catch (syncError) {
        unconfirmedParentDurability(
          syncError,
          "parent directory fsync failed while confirming absence",
        );
      }
      return;
    }
    throw error;
  }
  try {
    await syncParentDirectory(path, fileSystem);
  } catch (error) {
    unconfirmedParentDurability(error, "parent directory fsync failed after unlink");
  }
}
