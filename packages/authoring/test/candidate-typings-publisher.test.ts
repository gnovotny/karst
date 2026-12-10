import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";

import { afterEach, describe, expect, test, vi } from "vitest";

import { createFsCandidateTypingsPublisher } from "../src/candidate-typings-publisher";
import type {
  CandidatePublicationFence,
  CandidateTypingsPublisher,
  TypingsFreshness,
  TypingsPublishRequest,
  TypingsPublishResult,
} from "../src/publication-contracts";

type FailurePhase = "write" | "file-fsync" | "rename" | "directory-fsync";

const fsControl = vi.hoisted(() => ({
  collisionBytes: undefined as Uint8Array | undefined,
  collisionPath: undefined as string | undefined,
  directoryCloseAttempts: 0,
  directoryCloseFailure: false,
  directorySyncAttempts: 0,
  directorySyncSuccesses: 0,
  failurePhase: null as FailurePhase | null,
  fileCloseAttempts: 0,
  fileCloseFailure: false,
  fileSyncAttempts: 0,
  outputReadStarts: 0,
  temporaryOpenAttempts: 0,
  temporaryWriteStarts: 0,
  throwUndefinedForFailure: false,
  writeBarrier: undefined as
    | {
        readonly entered: () => void;
        readonly release: Promise<void>;
      }
    | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();

  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      const [path, flags] = args;
      const temporaryFile = typeof path === "string" && path.includes(".karst-tmp-");
      const directory = flags === "r";
      if (temporaryFile) {
        fsControl.temporaryOpenAttempts += 1;
        if (fsControl.collisionBytes !== undefined) {
          const collisionBytes = fsControl.collisionBytes;
          fsControl.collisionBytes = undefined;
          fsControl.collisionPath = path as string;
          await actual.writeFile(path, collisionBytes, { flag: "wx" });
        }
      }
      const handle = await actual.open(...args);

      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === "writeFile" && temporaryFile) {
            return async (...writeArgs: Parameters<typeof target.writeFile>) => {
              fsControl.temporaryWriteStarts += 1;
              const barrier = fsControl.writeBarrier;
              if (barrier !== undefined) {
                fsControl.writeBarrier = undefined;
                barrier.entered();
                await barrier.release;
              }
              if (fsControl.failurePhase === "write") {
                if (fsControl.throwUndefinedForFailure) throw undefined;
                throw new Error("injected write failure");
              }
              return target.writeFile(...writeArgs);
            };
          }
          if (property === "sync" && temporaryFile) {
            return async () => {
              fsControl.fileSyncAttempts += 1;
              if (fsControl.failurePhase === "file-fsync") {
                if (fsControl.throwUndefinedForFailure) throw undefined;
                throw new Error("injected file-fsync failure");
              }
              return target.sync();
            };
          }
          if (property === "sync" && directory) {
            return async () => {
              fsControl.directorySyncAttempts += 1;
              if (fsControl.failurePhase === "directory-fsync") {
                if (fsControl.throwUndefinedForFailure) throw undefined;
                throw new Error("injected directory-fsync failure");
              }
              await target.sync();
              fsControl.directorySyncSuccesses += 1;
            };
          }
          if (property === "close" && temporaryFile) {
            return async () => {
              fsControl.fileCloseAttempts += 1;
              await target.close();
              if (fsControl.fileCloseFailure) {
                throw new Error("injected file-close failure");
              }
            };
          }
          if (property === "close" && directory) {
            return async () => {
              fsControl.directoryCloseAttempts += 1;
              await target.close();
              if (fsControl.directoryCloseFailure) {
                throw new Error("injected directory-close failure");
              }
            };
          }

          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }),
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      if (fsControl.failurePhase === "rename") {
        throw new Error("injected rename failure");
      }
      return actual.rename(...args);
    }),
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
      fsControl.outputReadStarts += 1;
      return actual.readFile(...args);
    }),
  };
});

const FIRST_NAMESPACE = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const SECOND_NAMESPACE = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const BODY_A = new TextEncoder().encode("export interface A { readonly a: 1 }\r\n");
const BODY_B = new TextEncoder().encode("export interface B { readonly b: 2 }\n");

const temporaryRoots: string[] = [];

const alwaysCurrentFence = (): CandidatePublicationFence => {
  const controller = new AbortController();
  return Object.freeze({
    signal: controller.signal,
    isCurrent: () => true,
  });
};

afterEach(async () => {
  fsControl.collisionBytes = undefined;
  fsControl.collisionPath = undefined;
  fsControl.directoryCloseAttempts = 0;
  fsControl.directoryCloseFailure = false;
  fsControl.directorySyncAttempts = 0;
  fsControl.directorySyncSuccesses = 0;
  fsControl.failurePhase = null;
  fsControl.fileCloseAttempts = 0;
  fsControl.fileCloseFailure = false;
  fsControl.fileSyncAttempts = 0;
  fsControl.outputReadStarts = 0;
  fsControl.temporaryOpenAttempts = 0;
  fsControl.temporaryWriteStarts = 0;
  fsControl.throwUndefinedForFailure = false;
  fsControl.writeBarrier = undefined;
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-candidate-typings-"));
  temporaryRoots.push(root);
  return root;
}

function request(
  bytes: Uint8Array,
  freshness: TypingsFreshness = "fresh",
  publicNamespaceFingerprint = FIRST_NAMESPACE,
): TypingsPublishRequest {
  return {
    typings: { publicNamespaceFingerprint, bytes },
    freshness,
  };
}

function expectedOutput(
  bytes: Uint8Array,
  freshness: TypingsFreshness = "fresh",
  publicNamespaceFingerprint = FIRST_NAMESPACE,
): Uint8Array {
  const prefix =
    "/** Generated by Karst; do not hand-edit. */\n" +
    `/** karst-public-namespace: ${publicNamespaceFingerprint} */\n` +
    `/** karst-freshness: ${freshness} */\n\n`;
  return Buffer.concat([Buffer.from(prefix, "utf8"), Buffer.from(bytes)]);
}

async function expectDiskBytes(path: string, expected: Uint8Array): Promise<void> {
  expect(Buffer.from(await readFile(path))).toEqual(Buffer.from(expected));
}

async function expectNoOwnedTemporaryFiles(outputPath: string): Promise<void> {
  expect(await readdir(dirname(outputPath))).not.toContainEqual(
    expect.stringContaining(".karst-tmp-"),
  );
}

function blockNextTemporaryWrite(): {
  readonly entered: Promise<void>;
  release(): void;
} {
  let announceWrite!: () => void;
  let releaseWrite!: () => void;
  const entered = new Promise<void>((resolve) => {
    announceWrite = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  fsControl.writeBarrier = { entered: announceWrite, release };
  return { entered, release: releaseWrite };
}

describe("candidate-scoped typings publication", () => {
  test("publishes a fresh machine file on the first request", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "generated", "project.d.ts");
    await mkdir(join(root, "generated"));
    const publisher = createFsCandidateTypingsPublisher({ outputPath });

    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).resolves.toEqual({
      kind: "published",
      outputPath: publisher.outputPath,
    });
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
  });

  test("uses an injected owned-directory port for parent sync while still syncing staged file bytes", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    let parentSyncs = 0;
    let parentCloses = 0;
    const ownedDirectory = {
      openPath: vi.fn(async (path: string, flags: number) => {
        const handle = await open(path, flags);
        return new Proxy(handle, {
          get(target, property) {
            if (property === "sync")
              return async () => {
                parentSyncs += 1;
                await target.sync();
              };
            if (property === "close")
              return async () => {
                parentCloses += 1;
                await target.close();
              };
            const value = Reflect.get(target, property) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }),
    };
    const publisher = createFsCandidateTypingsPublisher({ outputPath, ownedDirectory });

    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).resolves.toEqual({
      kind: "published",
      outputPath: publisher.outputPath,
    });
    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).resolves.toEqual({
      kind: "unchanged",
      outputPath: publisher.outputPath,
    });
    expect(ownedDirectory.openPath).toHaveBeenCalledTimes(2);
    expect(ownedDirectory.openPath).toHaveBeenCalledWith(
      root,
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    expect(parentSyncs).toBe(2);
    expect(parentCloses).toBe(2);
    expect(fsControl.fileSyncAttempts).toBe(1);
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
  });

  test("concatenates the exact UTF-8 prefix and body bytes without newline decoding", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const body = Uint8Array.from([
      ...Buffer.from("declare const crlf: true;\r\n", "utf8"),
      0xff,
      0x00,
      0x0a,
    ]);
    const publisher = createFsCandidateTypingsPublisher({ outputPath });

    await publisher.publish(request(body, "stale", SECOND_NAMESPACE), alwaysCurrentFence());

    await expectDiskBytes(publisher.outputPath, expectedOutput(body, "stale", SECOND_NAMESPACE));
  });

  test.each([
    "",
    "b3:1234",
    `b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    `${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    `sha256:${"1".repeat(64)}`,
  ])("refuses invalid namespace fingerprint %j before any write", async (fingerprint) => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });

    await expect(
      publisher.publish(request(BODY_A, "fresh", fingerprint), alwaysCurrentFence()),
    ).rejects.toThrow(/publicNamespaceFingerprint/);
    expect(fsControl.temporaryOpenAttempts).toBe(0);
    expect(fsControl.temporaryWriteStarts).toBe(0);
    await expect(readdir(root)).resolves.toEqual([]);
  });

  test("ignores candidate-key churn when all public file facts are byte-identical", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    const firstTypings = Object.assign(
      { publicNamespaceFingerprint: FIRST_NAMESPACE, bytes: BODY_A },
      { candidateKey: { head: "first", workspace: "first" } },
    );
    const secondTypings = Object.assign(
      { publicNamespaceFingerprint: FIRST_NAMESPACE, bytes: BODY_A.slice() },
      { candidateKey: { head: "second", workspace: "second" } },
    );

    await publisher.publish({ typings: firstTypings, freshness: "fresh" }, alwaysCurrentFence());
    await expect(
      publisher.publish({ typings: secondTypings, freshness: "fresh" }, alwaysCurrentFence()),
    ).resolves.toEqual({ kind: "unchanged", outputPath: publisher.outputPath });
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
  });

  test.each([
    {
      name: "body change",
      before: request(BODY_A),
      after: request(BODY_B),
    },
    {
      name: "namespace change",
      before: request(BODY_A),
      after: request(BODY_A, "fresh", SECOND_NAMESPACE),
    },
    {
      name: "fresh to stale",
      before: request(BODY_A, "fresh"),
      after: request(BODY_A, "stale"),
    },
    {
      name: "stale to fresh",
      before: request(BODY_A, "stale"),
      after: request(BODY_A, "fresh"),
    },
  ])("publishes a complete replacement for $name", async ({ before, after }) => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    await publisher.publish(before, alwaysCurrentFence());

    await expect(publisher.publish(after, alwaysCurrentFence())).resolves.toEqual({
      kind: "published",
      outputPath: publisher.outputPath,
    });
    await expectDiskBytes(
      publisher.outputPath,
      expectedOutput(
        after.typings.bytes,
        after.freshness,
        after.typings.publicNamespaceFingerprint,
      ),
    );
  });

  test("an invalid newer candidate cannot replace the last successful body, which can be marked stale", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    await publisher.publish(request(BODY_A), alwaysCurrentFence());

    await expect(
      publisher.publish(request(BODY_B, "fresh", "b3:not-a-fingerprint"), alwaysCurrentFence()),
    ).rejects.toThrow(/publicNamespaceFingerprint/);
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A, "fresh"));

    await expect(
      publisher.publish(request(BODY_A, "stale"), alwaysCurrentFence()),
    ).resolves.toMatchObject({ kind: "published" });
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A, "stale"));
  });

  test("snapshots caller-owned bytes before the first await", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    const callerBytes = BODY_A.slice();
    const promised = publisher.publish(request(callerBytes), alwaysCurrentFence());

    callerBytes.fill(0x78);

    await promised;
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
  });

  test("replaces a pre-existing corrupt partial machine file", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    await writeFile(outputPath, "partial generated hea", "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });

    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).resolves.toMatchObject({
      kind: "published",
    });
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
  });

  test("does not replace output when the commit fence is obsolete", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = "original output";
    await writeFile(outputPath, originalOutput, "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const current = { value: true };
    const write = blockNextTemporaryWrite();
    const publishing = publisher.publish(request(BODY_B), {
      signal: new AbortController().signal,
      isCurrent: () => current.value,
    });

    await write.entered;
    current.value = false;
    write.release();

    await expect(publishing).resolves.toEqual({ kind: "obsolete" });
    expect(await readFile(outputPath, "utf8")).toBe(originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("fails closed when the fence throws", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = "original output";
    await writeFile(outputPath, originalOutput, "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const current = { throws: false };
    const write = blockNextTemporaryWrite();
    const publishing = publisher.publish(request(BODY_B), {
      signal: new AbortController().signal,
      isCurrent: () => {
        if (current.throws) throw new Error("fence failure");
        return true;
      },
    });

    await write.entered;
    current.throws = true;
    write.release();

    await expect(publishing).rejects.toThrow("fence failure");
    expect(await readFile(outputPath, "utf8")).toBe(originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("does not start filesystem work for a pre-aborted fence", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = "original output";
    await writeFile(outputPath, originalOutput, "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const controller = new AbortController();
    controller.abort();
    fsControl.temporaryOpenAttempts = 0;

    await expect(
      publisher.publish(request(BODY_B), {
        signal: controller.signal,
        isCurrent: () => true,
      }),
    ).resolves.toEqual({ kind: "obsolete" });

    expect(fsControl.temporaryOpenAttempts).toBe(0);
    expect(await readFile(outputPath, "utf8")).toBe(originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("returns obsolete for unchanged bytes when the fence is false", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = expectedOutput(BODY_A);
    await writeFile(outputPath, originalOutput);
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    let currentChecks = 0;

    await expect(
      publisher.publish(request(BODY_A), {
        signal: new AbortController().signal,
        isCurrent: () => {
          currentChecks += 1;
          return currentChecks === 1;
        },
      }),
    ).resolves.toEqual({ kind: "obsolete" });

    expect(currentChecks).toBe(2);
    await expectDiskBytes(outputPath, originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("does not replace output when the fence aborts after staging", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = "original output";
    await writeFile(outputPath, originalOutput, "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const controller = new AbortController();
    const write = blockNextTemporaryWrite();
    const publishing = publisher.publish(request(BODY_B), {
      signal: controller.signal,
      isCurrent: () => true,
    });

    await write.entered;
    controller.abort();
    write.release();

    await expect(publishing).resolves.toEqual({ kind: "obsolete" });
    expect(await readFile(outputPath, "utf8")).toBe(originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("rechecks an abort triggered synchronously by the commit fence", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const originalOutput = "original output";
    await writeFile(outputPath, originalOutput, "utf8");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const controller = new AbortController();
    let currentChecks = 0;
    const write = blockNextTemporaryWrite();
    const publishing = publisher.publish(request(BODY_B), {
      signal: controller.signal,
      isCurrent: () => {
        currentChecks += 1;
        if (currentChecks === 2) controller.abort();
        return true;
      },
    });

    await write.entered;
    write.release();

    await expect(publishing).resolves.toEqual({ kind: "obsolete" });
    expect(currentChecks).toBe(2);
    expect(await readFile(outputPath, "utf8")).toBe(originalOutput);
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("checks a queued request's fence after it reaches the queue head", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    await writeFile(outputPath, expectedOutput(BODY_A));
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const write = blockNextTemporaryWrite();
    const first = publisher.publish(request(BODY_B), alwaysCurrentFence());
    await write.entered;
    const current = { value: true };
    const second = publisher.publish(request(BODY_A, "stale", SECOND_NAMESPACE), {
      signal: new AbortController().signal,
      isCurrent: () => current.value,
    });

    current.value = false;
    write.release();

    await expect(first).resolves.toMatchObject({ kind: "published" });
    await expect(second).resolves.toEqual({ kind: "obsolete" });
    await expectDiskBytes(outputPath, expectedOutput(BODY_B));
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test("owns the fence carrier before queued publication work begins", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    await writeFile(outputPath, expectedOutput(BODY_A));
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const controller = new AbortController();
    let currentChecks = 0;
    const fence = {
      signal: controller.signal,
      isCurrent: () => {
        currentChecks += 1;
        return true;
      },
    };
    const write = blockNextTemporaryWrite();
    const publishing = publisher.publish(request(BODY_B), fence);
    await write.entered;
    const replacementController = new AbortController();
    replacementController.abort();
    fence.signal = replacementController.signal;
    fence.isCurrent = () => false;
    write.release();

    await expect(publishing).resolves.toMatchObject({ kind: "published" });
    expect(currentChecks).toBeGreaterThan(0);
    await expectDiskBytes(outputPath, expectedOutput(BODY_B));
    await expectNoOwnedTemporaryFiles(outputPath);
  });

  test.each([
    {
      name: "signal",
      fence: {
        signal: {} as AbortSignal,
        isCurrent: () => true,
      },
    },
    {
      name: "isCurrent",
      fence: {
        signal: new AbortController().signal,
        isCurrent: null as unknown as () => boolean,
      },
    },
  ])("rejects an invalid fence $name before creating a temporary file", async ({ fence }) => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });

    await expect(publisher.publish(request(BODY_A), fence)).rejects.toThrow(
      /candidate typings publication fence/,
    );
    expect(fsControl.temporaryOpenAttempts).toBe(0);
    await expect(readdir(root)).resolves.toEqual([]);
  });

  test("rejects a fence property-read failure before creating a temporary file", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });
    const fence = Object.defineProperty({}, "signal", {
      get() {
        throw new Error("signal getter failure");
      },
    }) as CandidatePublicationFence;

    await expect(publisher.publish(request(BODY_A), fence)).rejects.toThrow(
      "signal getter failure",
    );
    expect(fsControl.temporaryOpenAttempts).toBe(0);
    await expect(readdir(root)).resolves.toEqual([]);
  });

  test.each([
    { phase: "write" as const, visible: "old" as const },
    { phase: "file-fsync" as const, visible: "old" as const },
    { phase: "rename" as const, visible: "old" as const },
    { phase: "directory-fsync" as const, visible: "new" as const },
  ])("a $phase failure never exposes partial output", async ({ phase, visible }) => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    const oldBytes = expectedOutput(BODY_A);
    const newBytes = expectedOutput(BODY_B, "stale", SECOND_NAMESPACE);
    await publisher.publish(request(BODY_A), alwaysCurrentFence());
    fsControl.failurePhase = phase;

    await expect(
      publisher.publish(request(BODY_B, "stale", SECOND_NAMESPACE), alwaysCurrentFence()),
    ).rejects.toThrow(`injected ${phase} failure`);

    const visibleBytes = await readFile(publisher.outputPath);
    expect([Buffer.from(oldBytes), Buffer.from(newBytes)]).toContainEqual(visibleBytes);
    expect(visibleBytes).toEqual(Buffer.from(visible === "old" ? oldBytes : newBytes));
  });

  test("an identical retry completes parent durability after a post-rename fsync failure", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    await publisher.publish(request(BODY_A), alwaysCurrentFence());
    fsControl.directorySyncAttempts = 0;
    fsControl.directorySyncSuccesses = 0;
    fsControl.directoryCloseAttempts = 0;
    fsControl.failurePhase = "directory-fsync";

    await expect(publisher.publish(request(BODY_B), alwaysCurrentFence())).rejects.toThrow(
      "injected directory-fsync failure",
    );
    expect(fsControl.directorySyncAttempts).toBe(1);
    expect(fsControl.directorySyncSuccesses).toBe(0);
    expect(fsControl.directoryCloseAttempts).toBe(1);
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_B));

    fsControl.failurePhase = null;
    await expect(publisher.publish(request(BODY_B), alwaysCurrentFence())).resolves.toEqual({
      kind: "unchanged",
      outputPath: publisher.outputPath,
    });
    expect(fsControl.directorySyncAttempts).toBe(2);
    expect(fsControl.directorySyncSuccesses).toBe(1);
    expect(fsControl.directoryCloseAttempts).toBe(2);
  });

  test("leaves a colliding temporary path untouched when exclusive open fails", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    const collisionBytes = new TextEncoder().encode("pre-existing collision");
    fsControl.collisionBytes = collisionBytes;

    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).rejects.toMatchObject({
      code: "EEXIST",
    });

    expect(fsControl.temporaryOpenAttempts).toBe(1);
    expect(fsControl.collisionPath).toBeDefined();
    expect(await readFile(fsControl.collisionPath!)).toEqual(Buffer.from(collisionBytes));
    await expect(readdir(root)).resolves.toEqual([basename(fsControl.collisionPath!)]);
  });

  test.each(["write", "file-fsync"] as const)(
    "preserves a hostile undefined $phase failure when file close also fails",
    async (phase) => {
      const root = await makeRoot();
      const publisher = createFsCandidateTypingsPublisher({
        outputPath: join(root, "project.d.ts"),
      });
      await publisher.publish(request(BODY_A), alwaysCurrentFence());
      fsControl.failurePhase = phase;
      fsControl.fileCloseAttempts = 0;
      fsControl.fileCloseFailure = true;
      fsControl.throwUndefinedForFailure = true;

      let fulfilled = false;
      let rejection: unknown = Symbol("not rejected");
      try {
        await publisher.publish(request(BODY_B), alwaysCurrentFence());
        fulfilled = true;
      } catch (error) {
        rejection = error;
      }

      expect(fulfilled).toBe(false);
      expect(rejection).toBeUndefined();
      expect(fsControl.fileCloseAttempts).toBe(1);
      await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_A));
    },
  );

  test("preserves a hostile undefined directory-fsync failure when directory close also fails", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    await publisher.publish(request(BODY_A), alwaysCurrentFence());
    fsControl.failurePhase = "directory-fsync";
    fsControl.directoryCloseAttempts = 0;
    fsControl.directoryCloseFailure = true;
    fsControl.throwUndefinedForFailure = true;

    let fulfilled = false;
    let rejection: unknown = Symbol("not rejected");
    try {
      await publisher.publish(request(BODY_B), alwaysCurrentFence());
      fulfilled = true;
    } catch (error) {
      rejection = error;
    }

    expect(fulfilled).toBe(false);
    expect(rejection).toBeUndefined();
    expect(fsControl.directoryCloseAttempts).toBe(1);
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_B));
  });

  test("a failed publication does not poison the canonical-path queue", async () => {
    const root = await makeRoot();
    const publisher = createFsCandidateTypingsPublisher({
      outputPath: join(root, "project.d.ts"),
    });
    fsControl.failurePhase = "write";
    await expect(publisher.publish(request(BODY_A), alwaysCurrentFence())).rejects.toThrow(
      "injected write failure",
    );

    fsControl.failurePhase = null;
    await expect(publisher.publish(request(BODY_B), alwaysCurrentFence())).resolves.toEqual({
      kind: "published",
      outputPath: publisher.outputPath,
    });
    await expectDiskBytes(publisher.outputPath, expectedOutput(BODY_B));
  });

  test("requires an absolute output path", async () => {
    await expect(async () => {
      const publisher = createFsCandidateTypingsPublisher({
        outputPath: "relative/project.d.ts",
      });
      await publisher.publish(request(BODY_A), alwaysCurrentFence());
    }).rejects.toThrow(/absolute/);
  });

  test.each(["missing", "file"] as const)(
    "rejects a %s parent before creating a temporary sibling",
    async (parentKind) => {
      const root = await makeRoot();
      const parent = join(root, parentKind);
      if (parentKind === "file") await writeFile(parent, "not a directory", "utf8");

      await expect(async () => {
        const publisher = createFsCandidateTypingsPublisher({
          outputPath: join(parent, "project.d.ts"),
        });
        await publisher.publish(request(BODY_A), alwaysCurrentFence());
      }).rejects.toThrow();

      expect(fsControl.temporaryOpenAttempts).toBe(0);
      expect(fsControl.temporaryWriteStarts).toBe(0);
      await expect(readdir(root)).resolves.toEqual(parentKind === "file" ? ["file"] : []);
    },
  );

  test("serializes concurrent calls made through one publisher", async () => {
    const root = await makeRoot();
    const outputPath = join(root, "project.d.ts");
    const publisher = createFsCandidateTypingsPublisher({ outputPath });

    await expectSerialized(publisher, publisher);
  });

  test("serializes across publisher instances by canonical final path", async () => {
    const root = await makeRoot();
    const realParent = join(root, "real");
    const aliasParent = join(root, "alias");
    await mkdir(realParent);
    await symlink(realParent, aliasParent, "dir");
    const direct = createFsCandidateTypingsPublisher({
      outputPath: join(realParent, "project.d.ts"),
    });
    const aliased = createFsCandidateTypingsPublisher({
      outputPath: join(aliasParent, "project.d.ts"),
    });

    await expectSerialized(direct, aliased);
  });
});

async function expectSerialized(
  firstPublisher: CandidateTypingsPublisher,
  secondPublisher: CandidateTypingsPublisher,
): Promise<void> {
  let announceWrite!: () => void;
  let releaseWrite!: () => void;
  const writeEntered = new Promise<void>((resolve) => {
    announceWrite = resolve;
  });
  const writeRelease = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  fsControl.writeBarrier = { entered: announceWrite, release: writeRelease };
  fsControl.outputReadStarts = 0;

  const completionOrder: Array<{
    readonly request: "first" | "second";
    readonly result: TypingsPublishResult;
  }> = [];
  const first = firstPublisher.publish(request(BODY_A), alwaysCurrentFence()).then((result) => {
    completionOrder.push({ request: "first", result });
    return result;
  });
  await writeEntered;
  const second = secondPublisher
    .publish(request(BODY_B, "stale", SECOND_NAMESPACE), alwaysCurrentFence())
    .then((result) => {
      completionOrder.push({ request: "second", result });
      return result;
    });

  await Promise.resolve();
  const readsBeforeRelease = fsControl.outputReadStarts;
  const startsBeforeRelease = fsControl.temporaryWriteStarts;
  releaseWrite();
  const results = await Promise.all([first, second]);

  expect(readsBeforeRelease).toBe(1);
  expect(startsBeforeRelease).toBe(1);
  expect(completionOrder.map(({ request: label }) => label)).toEqual(["first", "second"]);
  expect(results.map(({ kind }) => kind)).toEqual(["published", "published"]);
  const finalCompletion = completionOrder.at(-1)!;
  const expected =
    finalCompletion.request === "first"
      ? expectedOutput(BODY_A)
      : expectedOutput(BODY_B, "stale", SECOND_NAMESPACE);
  expect(finalCompletion.result.kind).not.toBe("obsolete");
  if (finalCompletion.result.kind === "obsolete") {
    throw new Error("always-current serialized publication became obsolete");
  }
  await expectDiskBytes(finalCompletion.result.outputPath, expected);
}
