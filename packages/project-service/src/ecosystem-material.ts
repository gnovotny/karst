import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { nodeOwnedDirectory } from "@karst/os/node";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { encodeFinalProjectHeadRefV2 } from "@karst/authoring/project-session";
import { clientModuleUrl, sameHeadRef, type FinalProjectHeadRefV2 } from "@karst/atlas";
import {
  canonicalEcosystemCandidateIdentity,
  ecosystemCandidateIdentityOf,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import type { EmittedModule } from "@karst/client-compiler/source-only";

import { canonicalPublicationJson } from "./publication-receipt.js";

export type { EcosystemCandidateIdentityV1 } from "@karst/client-compiler/session-compile";

export interface EcosystemCandidateMaterialV1 extends EcosystemCandidateIdentityV1 {
  readonly module: EmittedModule;
}

interface AcceptedEcosystemMaterialV1 extends EcosystemCandidateMaterialV1 {
  readonly acceptedHead: FinalProjectHeadRefV2;
}

export interface PutEcosystemCandidateInput {
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: `b3:${string}`;
  readonly module: EmittedModule;
}

export interface EcosystemMaterialStore {
  putCandidate(input: PutEcosystemCandidateInput): Promise<EcosystemCandidateMaterialV1>;
  readCandidate(digest: `b3:${string}`): Promise<EcosystemCandidateMaterialV1 | undefined>;
  /**
   * A retained, fully re-verified candidate built from exactly this installed graph, requested
   * roster and base library, if one exists. Ecosystem builds are production builds whose output
   * those three inputs determine, so recovery reuses it instead of bundling again.
   */
  findCandidate(
    identity: Omit<PutEcosystemCandidateInput, "module">,
  ): Promise<EcosystemCandidateMaterialV1 | undefined>;
  joinAcceptedHead(
    head: FinalProjectHeadRefV2,
    identity: EcosystemCandidateIdentityV1,
  ): Promise<AcceptedEcosystemMaterialV1>;
  readAcceptedHead(head: FinalProjectHeadRefV2): Promise<AcceptedEcosystemMaterialV1 | undefined>;
  /** Candidates named by WAL identities or accepted-head joins are never reclaimed. */
  reclaimCandidates(walReferences: readonly EcosystemCandidateIdentityV1[]): Promise<void>;
}

export interface EcosystemMaterialStoreObservation {
  /** Test-only observation emitted after the directory handle has completed fsync. */
  readonly afterDirectorySync?: (path: string) => void;
}

interface EncodedCandidate {
  readonly revision: 1;
  readonly ecosystemCandidateDigest: `b3:${string}`;
  readonly installedGraphIdentity: `b3:${string}`;
  readonly sortedRequestedSpecifiers: readonly string[];
  readonly baseClientLibraryHash: `b3:${string}`;
  readonly ecosystemModuleHash: `b3:${string}`;
  readonly ecosystemModuleUrl: string;
  readonly bytesBase64: string;
  readonly mapBase64: string;
}

interface AcceptedJoin {
  readonly revision: 1;
  readonly acceptedHead: FinalProjectHeadRefV2;
  readonly ecosystemCandidateDigest: `b3:${string}`;
}

const ENC = new TextEncoder();
const GRAPH = /^b3:[0-9a-f]{32}$/u;

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError(`${at} has an invalid exact shape`);
  }
  return value as Record<string, unknown>;
}

function ownHead(value: unknown): FinalProjectHeadRefV2 {
  encodeFinalProjectHeadRefV2(value);
  return Object.freeze({ ...(value as FinalProjectHeadRefV2) });
}

function ownRoster(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.some((member) => typeof member !== "string" || member.length === 0)
  ) {
    throw new TypeError("ecosystem requested-specifier roster is invalid");
  }
  const roster = [...(value as string[])];
  if (roster.some((specifier, index) => index > 0 && roster[index - 1]! >= specifier)) {
    throw new TypeError("ecosystem requested-specifier roster must be unique and sorted");
  }
  return Object.freeze(roster);
}

function canonicalBase64(value: unknown, at: string): Uint8Array {
  if (typeof value !== "string") throw new TypeError(`${at} must be base64`);
  const bytes = Uint8Array.from(Buffer.from(value, "base64"));
  if (Buffer.from(bytes).toString("base64") !== value)
    throw new TypeError(`${at} is not canonical base64`);
  return bytes;
}

function encodedCandidate(material: EcosystemCandidateMaterialV1): EncodedCandidate {
  return Object.freeze({
    ...ecosystemCandidateIdentityOf(material),
    bytesBase64: Buffer.from(material.module.bytes).toString("base64"),
    mapBase64: Buffer.from(material.module.map).toString("base64"),
  });
}

function candidatePayloadBytes(
  input: Omit<EncodedCandidate, "revision" | "ecosystemCandidateDigest">,
): Uint8Array {
  return ENC.encode(
    canonicalPublicationJson({
      domain: "ecosystem-candidate-v1",
      ...input,
    }),
  );
}

async function candidateDigest(
  input: Omit<EncodedCandidate, "revision" | "ecosystemCandidateDigest">,
) {
  return hashCanonicalId("b3:", candidatePayloadBytes(input));
}

/** Exact content-addressed candidate payload retained by accepted history. */
export function ecosystemCandidateArtifactBytesV1(
  material: EcosystemCandidateMaterialV1,
): Uint8Array {
  const { revision: _revision, ecosystemCandidateDigest, ...payload } = encodedCandidate(material);
  const bytes = candidatePayloadBytes(payload);
  if (hashCanonicalId("b3:", bytes) !== ecosystemCandidateDigest) {
    throw new TypeError("ecosystem candidate bytes do not reproduce the retained identity");
  }
  return bytes;
}

async function ownCandidate(value: unknown): Promise<EcosystemCandidateMaterialV1> {
  const record = exactRecord(
    value,
    [
      "revision",
      "ecosystemCandidateDigest",
      "installedGraphIdentity",
      "sortedRequestedSpecifiers",
      "baseClientLibraryHash",
      "ecosystemModuleHash",
      "ecosystemModuleUrl",
      "bytesBase64",
      "mapBase64",
    ],
    "ecosystem candidate",
  );
  const identity = canonicalEcosystemCandidateIdentity({
    revision: record.revision,
    ecosystemCandidateDigest: record.ecosystemCandidateDigest,
    installedGraphIdentity: record.installedGraphIdentity,
    sortedRequestedSpecifiers: record.sortedRequestedSpecifiers,
    baseClientLibraryHash: record.baseClientLibraryHash,
    ecosystemModuleHash: record.ecosystemModuleHash,
    ecosystemModuleUrl: record.ecosystemModuleUrl,
  });
  const bytes = canonicalBase64(record.bytesBase64, "ecosystem candidate bytes");
  const map = canonicalBase64(record.mapBase64, "ecosystem candidate map");
  if (hashCanonicalId("b3:", bytes) !== identity.ecosystemModuleHash) {
    throw new TypeError("ecosystem candidate module bytes differ from their hash");
  }
  const digest = await candidateDigest({
    installedGraphIdentity: identity.installedGraphIdentity,
    sortedRequestedSpecifiers: identity.sortedRequestedSpecifiers,
    baseClientLibraryHash: identity.baseClientLibraryHash,
    ecosystemModuleHash: identity.ecosystemModuleHash,
    ecosystemModuleUrl: identity.ecosystemModuleUrl,
    bytesBase64: record.bytesBase64 as string,
    mapBase64: record.mapBase64 as string,
  });
  if (digest !== identity.ecosystemCandidateDigest) {
    throw new TypeError("ecosystem candidate digest does not re-derive");
  }
  return Object.freeze({
    ...identity,
    module: Object.freeze({
      bytes,
      map,
      hash: identity.ecosystemModuleHash,
      url: identity.ecosystemModuleUrl,
    }),
  });
}

async function materialFor(
  input: PutEcosystemCandidateInput,
): Promise<EcosystemCandidateMaterialV1> {
  if (
    !GRAPH.test(input.installedGraphIdentity) ||
    !isCanonicalId("b3:", input.baseClientLibraryHash)
  ) {
    throw new TypeError("ecosystem candidate build authority is invalid");
  }
  const roster = ownRoster(input.sortedRequestedSpecifiers);
  // One private copy is hashed and becomes the material's bytes, so the material holds exactly the
  // array whose hash it records.
  const bytes = Uint8Array.from(input.module.bytes);
  const map = Uint8Array.from(input.module.map);
  const moduleHash = hashCanonicalId("b3:", bytes);
  if (moduleHash !== input.module.hash || input.module.url !== clientModuleUrl(moduleHash)) {
    throw new TypeError("ecosystem candidate module identity is invalid");
  }
  const bytesBase64 = Buffer.from(bytes).toString("base64");
  const mapBase64 = Buffer.from(map).toString("base64");
  const digest = await candidateDigest({
    installedGraphIdentity: input.installedGraphIdentity,
    sortedRequestedSpecifiers: roster,
    baseClientLibraryHash: input.baseClientLibraryHash,
    ecosystemModuleHash: moduleHash as `b3:${string}`,
    ecosystemModuleUrl: input.module.url,
    bytesBase64,
    mapBase64,
  });
  return Object.freeze({
    revision: 1,
    ecosystemCandidateDigest: digest,
    installedGraphIdentity: input.installedGraphIdentity,
    sortedRequestedSpecifiers: roster,
    baseClientLibraryHash: input.baseClientLibraryHash,
    ecosystemModuleHash: moduleHash as `b3:${string}`,
    ecosystemModuleUrl: input.module.url,
    module: Object.freeze({
      bytes,
      map,
      hash: moduleHash,
      url: input.module.url,
    }),
  });
}

function sameIdentity(
  left: EcosystemCandidateIdentityV1,
  right: EcosystemCandidateIdentityV1,
): boolean {
  return canonicalPublicationJson(left) === canonicalPublicationJson(right);
}

function headKey(head: FinalProjectHeadRefV2): string {
  return Buffer.from(canonicalPublicationJson(head)).toString("base64url");
}

function candidateKey(digest: `b3:${string}`): string {
  return digest.replace(":", "-");
}

async function syncDirectory(
  path: string,
  observation: EcosystemMaterialStoreObservation,
): Promise<void> {
  const handle = await nodeOwnedDirectory.openPath(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await handle.sync();
    observation.afterDirectorySync?.(path);
  } finally {
    await handle.close();
  }
}

async function ensureDurableDirectory(
  path: string,
  observation: EcosystemMaterialStoreObservation,
): Promise<void> {
  const parent = dirname(path);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT" && parent !== path) {
      await ensureDurableDirectory(parent, observation);
      await ensureDurableDirectory(path, observation);
      return;
    }
    if (code !== "EEXIST") throw error;
  }
  await syncDirectory(path, observation);
  if (parent !== path) await syncDirectory(parent, observation);
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return undefined;
    throw error;
  }
}

/** `writeImmutable` stages each file beside its final name; an interrupted write leaves it behind. */
function isTemporaryName(name: string): boolean {
  return /\.json\.tmp-[0-9a-f-]+$/u.test(name);
}

async function writeImmutable(
  path: string,
  value: unknown,
  observation: EcosystemMaterialStoreObservation,
): Promise<"written" | "exists"> {
  await ensureDurableDirectory(dirname(path), observation);
  const temporary = `${path}.tmp-${globalThis.crypto.randomUUID()}`;
  const handle = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(`${canonicalPublicationJson(value)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    const directory = await nodeOwnedDirectory.openPath(
      dirname(path),
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      const publication = await nodeOwnedDirectory.publishNoReplace(
        directory,
        basename(temporary),
        basename(path),
      );
      if (publication !== "moved") await unlink(temporary);
    } finally {
      await directory.close();
    }
    await syncDirectory(dirname(path), observation);
    return "written";
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "EEXIST") return "exists";
    throw error;
  }
}

/** Durable candidate/WAL/head join store. Publication has no builder or search seam. */
export function createFsEcosystemMaterialStore(
  root: string,
  observation: EcosystemMaterialStoreObservation = {},
): EcosystemMaterialStore {
  const exactRoot = resolve(root);
  const candidateRoot = join(exactRoot, "candidates");
  const acceptedRoot = join(exactRoot, "accepted-heads");
  const candidatePath = (digest: `b3:${string}`) =>
    join(candidateRoot, `${candidateKey(digest)}.json`);
  const acceptedPath = (head: FinalProjectHeadRefV2) => join(acceptedRoot, `${headKey(head)}.json`);

  const readCandidate = async (
    digest: `b3:${string}`,
  ): Promise<EcosystemCandidateMaterialV1 | undefined> => {
    if (!isCanonicalId("b3:", digest))
      throw new TypeError("ecosystem candidate lookup digest is invalid");
    const value = await readJson(candidatePath(digest));
    if (value === undefined) return undefined;
    const material = await ownCandidate(value);
    if (material.ecosystemCandidateDigest !== digest) {
      throw new TypeError("ecosystem candidate lookup key differs from stored material");
    }
    return material;
  };

  const readAcceptedHead = async (
    headValue: FinalProjectHeadRefV2,
  ): Promise<AcceptedEcosystemMaterialV1 | undefined> => {
    const head = ownHead(headValue);
    const value = await readJson(acceptedPath(head));
    if (value === undefined) return undefined;
    const record = exactRecord(
      value,
      ["revision", "acceptedHead", "ecosystemCandidateDigest"],
      "accepted ecosystem join",
    );
    if (
      record.revision !== 1 ||
      typeof record.ecosystemCandidateDigest !== "string" ||
      !isCanonicalId("b3:", record.ecosystemCandidateDigest)
    ) {
      throw new TypeError("accepted ecosystem join is invalid");
    }
    const acceptedHead = ownHead(record.acceptedHead);
    if (!sameHeadRef(acceptedHead, head))
      throw new TypeError("accepted ecosystem lookup key differs from stored head");
    const material = await readCandidate(record.ecosystemCandidateDigest as `b3:${string}`);
    if (material === undefined)
      throw new TypeError("accepted ecosystem join names missing candidate material");
    return Object.freeze({ ...material, acceptedHead });
  };

  const store: EcosystemMaterialStore = {
    async putCandidate(input: PutEcosystemCandidateInput) {
      const material = await materialFor(input);
      const path = candidatePath(material.ecosystemCandidateDigest);
      const result = await writeImmutable(path, encodedCandidate(material), observation);
      if (result === "exists") {
        const existing = await readCandidate(material.ecosystemCandidateDigest);
        if (
          existing === undefined ||
          canonicalPublicationJson(encodedCandidate(existing)) !==
            canonicalPublicationJson(encodedCandidate(material))
        ) {
          throw new TypeError("immutable ecosystem candidate digest binds different material");
        }
        return existing;
      }
      return material;
    },
    readCandidate,
    async findCandidate(identity) {
      const roster = ownRoster(identity.sortedRequestedSpecifiers);
      let names: string[];
      try {
        names = (await readdir(candidateRoot)).sort();
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code === "ENOENT") return undefined;
        throw error;
      }
      for (const name of names) {
        if (isTemporaryName(name)) continue;
        const match = new RegExp(
          `^(b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})\\.json$`,
          "u",
        ).exec(name);
        if (match === null)
          throw new TypeError("ecosystem candidate directory contains an invalid entry");
        const material = await readCandidate(match[1]!.replace("-", ":") as `b3:${string}`);
        if (
          material !== undefined &&
          material.installedGraphIdentity === identity.installedGraphIdentity &&
          material.baseClientLibraryHash === identity.baseClientLibraryHash &&
          material.sortedRequestedSpecifiers.length === roster.length &&
          material.sortedRequestedSpecifiers.every(
            (specifier, index) => specifier === roster[index],
          )
        ) {
          return material;
        }
      }
      return undefined;
    },
    async joinAcceptedHead(
      headValue: FinalProjectHeadRefV2,
      identityValue: EcosystemCandidateIdentityV1,
    ) {
      const head = ownHead(headValue);
      const identity = canonicalEcosystemCandidateIdentity(identityValue);
      const material = await readCandidate(identity.ecosystemCandidateDigest);
      if (material === undefined)
        throw new TypeError("accepted ecosystem candidate material is missing");
      if (!sameIdentity(ecosystemCandidateIdentityOf(material), identity)) {
        throw new TypeError("accepted ecosystem candidate identity differs from stored material");
      }
      const joinValue: AcceptedJoin = Object.freeze({
        revision: 1,
        acceptedHead: head,
        ecosystemCandidateDigest: identity.ecosystemCandidateDigest,
      });
      const result = await writeImmutable(acceptedPath(head), joinValue, observation);
      if (result === "exists") {
        const existing = await readAcceptedHead(head);
        if (
          existing === undefined ||
          existing.ecosystemCandidateDigest !== identity.ecosystemCandidateDigest
        ) {
          throw new TypeError("accepted head already binds a different ecosystem candidate");
        }
        return existing;
      }
      return Object.freeze({ ...material, acceptedHead: head });
    },
    readAcceptedHead,
    async reclaimCandidates(walReferences: readonly EcosystemCandidateIdentityV1[]) {
      const protectedDigests = new Set(
        walReferences.map(
          (reference) => canonicalEcosystemCandidateIdentity(reference).ecosystemCandidateDigest,
        ),
      );
      try {
        for (const name of await readdir(acceptedRoot)) {
          const value = await readJson(join(acceptedRoot, name));
          const record = exactRecord(
            value,
            ["revision", "acceptedHead", "ecosystemCandidateDigest"],
            "accepted ecosystem join",
          );
          if (
            record.revision !== 1 ||
            typeof record.ecosystemCandidateDigest !== "string" ||
            !isCanonicalId("b3:", record.ecosystemCandidateDigest)
          ) {
            throw new TypeError("accepted ecosystem join is invalid");
          }
          protectedDigests.add(record.ecosystemCandidateDigest as `b3:${string}`);
        }
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code !== "ENOENT") throw error;
      }
      try {
        for (const name of await readdir(candidateRoot)) {
          if (isTemporaryName(name)) continue;
          const match = new RegExp(
            `^(b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})\\.json$`,
            "u",
          ).exec(name);
          if (match === null)
            throw new TypeError("ecosystem candidate directory contains an invalid entry");
          const digest = match[1]!.replace("-", ":") as `b3:${string}`;
          if (!protectedDigests.has(digest)) await unlink(join(candidateRoot, name));
        }
        await syncDirectory(candidateRoot, observation);
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code !== "ENOENT") throw error;
      }
    },
  };
  return Object.freeze(store);
}
