/**
 * Deploy's list of past deploys in the project's host state: one JSON file in
 * `KARSTBOX_SECRETS_FOLDER`, which the browser runtime backs with storage beside the project's
 * environment file. It survives a reload and a restart, and is outside the gate: accepted history,
 * exports and the product agent's tools never read it. A listed deploy keeps its account's token
 * (for Delete) and its claim link until it expires or Cloudflare refuses the token.
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { KARSTBOX_SECRETS_FOLDER } from "@karst/os/browser-storage";

import type { CloudflareRemovalV1 } from "./deploy.js";

const FORMAT = "karst.project/deploys/2";
const FILE = "deploys.json";

/** One listed deploy as the service keeps it: the token and claim link only while available. */
export type StoredDeployV1 = {
  readonly deployId: string;
  readonly deployedAt: number;
  /** When the latest update finished; null without one. */
  readonly updatedAt: number | null;
  readonly acceptedRevisionId: string;
  readonly url: string;
  readonly expiresAt: number;
} & (
  | {
      readonly standing: "available";
      readonly claimUrl: string;
      readonly removal: CloudflareRemovalV1;
      /** The last Durable Object migration the deployed Worker took (`updateDeployment`). */
      readonly migrationTag: string | null;
    }
  | { readonly standing: "expired" | "token-refused" }
);

/** The list, newest first. Its one writer is the runtime's service process (`deploy-route.ts`). */
export interface DeployRecordStoreV1 {
  read(): Promise<readonly StoredDeployV1[]>;
  write(records: readonly StoredDeployV1[]): Promise<void>;
}

/** The list's file under the project root. */
export function projectDeployRecordsPath(root: string): string {
  return join(root, KARSTBOX_SECRETS_FOLDER, FILE);
}

/** A malformed or unreadable file; the message names no content, which holds tokens. */
function unreadable(reason: string): Error {
  return new Error(`the deploy list ${FILE} is unreadable (${reason})`);
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function removalOf(value: unknown): CloudflareRemovalV1 {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["accountId", "token", "workerName", "databaseIds"]) ||
    !isText(value.accountId, 128) ||
    !isText(value.token, 1024) ||
    !isText(value.workerName, 128) ||
    !Array.isArray(value.databaseIds) ||
    !value.databaseIds.every((id) => isText(id, 128))
  )
    throw unreadable("removal");
  return Object.freeze({
    accountId: value.accountId,
    token: value.token,
    workerName: value.workerName,
    databaseIds: Object.freeze([...(value.databaseIds as string[])]),
  });
}

const BASE = [
  "deployId",
  "deployedAt",
  "updatedAt",
  "acceptedRevisionId",
  "url",
  "expiresAt",
  "standing",
];

function storedOf(value: unknown): StoredDeployV1 {
  if (!isRecord(value)) throw unreadable("row");
  const available = value.standing === "available";
  if (
    !exactKeys(value, available ? [...BASE, "claimUrl", "removal", "migrationTag"] : BASE) ||
    !isText(value.deployId, 64) ||
    !isTime(value.deployedAt) ||
    !(value.updatedAt === null || isTime(value.updatedAt)) ||
    !isText(value.acceptedRevisionId, 128) ||
    !isText(value.url, 2048) ||
    !isTime(value.expiresAt) ||
    (!available && value.standing !== "expired" && value.standing !== "token-refused")
  )
    throw unreadable("row");
  const row = {
    deployId: value.deployId,
    deployedAt: value.deployedAt,
    updatedAt: value.updatedAt,
    acceptedRevisionId: value.acceptedRevisionId,
    url: value.url,
    expiresAt: value.expiresAt,
  };
  if (!available)
    return Object.freeze({ ...row, standing: value.standing as "expired" | "token-refused" });
  if (
    !isText(value.claimUrl, 2048) ||
    !(value.migrationTag === null || isText(value.migrationTag, 128))
  )
    throw unreadable("row");
  return Object.freeze({
    ...row,
    standing: "available",
    claimUrl: value.claimUrl,
    removal: removalOf(value.removal),
    migrationTag: value.migrationTag,
  });
}

/** The list a file's text holds. */
export function parseDeployRecords(text: string): readonly StoredDeployV1[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw unreadable("not JSON");
  }
  if (
    !isRecord(value) ||
    !exactKeys(value, ["format", "deploys"]) ||
    value.format !== FORMAT ||
    !Array.isArray(value.deploys)
  )
    throw unreadable("format");
  return Object.freeze(value.deploys.map(storedOf));
}

/**
 * The list in the file at `path`, replaced whole through a temporary file in the same folder and a
 * rename, as Secrets saves the environment file, so a reader sees the old list or the new one.
 */
export function fileDeployRecordStore(path: string): DeployRecordStoreV1 {
  return Object.freeze({
    async read() {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code === "ENOENT") return [];
        throw unreadable(typeof code === "string" ? code : "read failed");
      }
      return parseDeployRecords(text);
    },
    async write(records: readonly StoredDeployV1[]) {
      const folder = dirname(path);
      const temporary = join(folder, `${FILE}.${crypto.randomUUID()}.tmp`);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, JSON.stringify({ format: FORMAT, deploys: records }), {
          flag: "wx",
          mode: 0o600,
        });
        await rename(temporary, path);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
  });
}
