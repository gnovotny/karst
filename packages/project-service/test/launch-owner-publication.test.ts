// Launch-owner producers: the host child and the PGlite worker publish their own identity through
// the injected ProcessIdentity provider, in today's exact byte format.
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProcessIdentity, ProcessIdentityRecord } from "@karst/os";
import { nodeProcessIdentity } from "@karst/os/node";

import { publishLaunchOwner as publishHostChildLaunchOwner } from "../src/project-service-host-child.js";
import { publishLaunchOwner as publishPGliteWorkerLaunchOwner } from "../src/pglite-worker.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "karst-launch-owner-"));
  roots.push(path);
  return path;
}

const FIXED: ProcessIdentityRecord = Object.freeze({
  processId: 4242,
  startTime: "987654",
  executable: Object.freeze({
    path: "node",
    identity: Object.freeze({ dev: 2049, ino: 131, mode: 32768 }),
  }),
});

function fixedSelf(record: ProcessIdentityRecord | null | (() => never)): ProcessIdentity {
  return {
    ...nodeProcessIdentity,
    self: () => (typeof record === "function" ? record() : record),
  };
}

function hostChildArgv(directory: string): string[] {
  return [
    "--project-service-child",
    join(directory, "payload.json"),
    join(directory, "pid.json"),
    "tok",
    "b3:manifest",
    "version:v",
    "3",
  ];
}

describe("project-service host child launch owner", () => {
  it("publishes a fixed provider identity in today's exact bytes", async () => {
    const directory = await root();
    await expect(
      publishHostChildLaunchOwner(hostChildArgv(directory), fixedSelf(FIXED)),
    ).resolves.toBe("tok");
    expect(await readFile(join(directory, "launch-owner.json"), "utf8")).toBe(
      '{"revision":1,"token":"tok","manifestDigest":"b3:manifest","versionId":"version:v","generation":3,' +
        '"processId":4242,"startTime":"987654","executable":{"path":"node","identity":{"dev":2049,"ino":131,"mode":32768}}}\n',
    );
  });

  it.each([
    ["unavailable", null],
    [
      "malformed",
      () => {
        throw new TypeError("process stat start time is malformed");
      },
    ],
  ] as const)(
    "refuses %s identity with today's text before creating the owner file",
    async (_label, record) => {
      const directory = await root();
      await expect(
        publishHostChildLaunchOwner(hostChildArgv(directory), fixedSelf(record)),
      ).rejects.toThrow(new TypeError("project-service child process identity is malformed"));
      await expect(lstat(join(directory, "launch-owner.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );
});

describe("PGlite worker launch owner", () => {
  const binding = Object.freeze({
    revision: 1 as const,
    projectInstanceId: "local-app:launch-owner",
    incarnation: "1",
    token: "1".repeat(32),
    manifestDigest: `b3:${"2".repeat(32)}`,
  });
  const startup = (directory: string) =>
    Object.freeze({
      revision: 1 as const,
      dataDir: join(directory, "data"),
      socketsDirectory: join(directory, "sockets"),
      socketPath: join(directory, "sockets", "pglite.sock"),
      launchOwnerPath: join(directory, "launch-owner.json"),
      readinessPath: join(directory, "readiness.json"),
      binding,
    });
  const bindingBytes =
    '{"revision":1,"projectInstanceId":"local-app:launch-owner","incarnation":"1",' +
    `"token":"${"1".repeat(32)}","manifestDigest":"b3:${"2".repeat(32)}"}`;

  it("publishes a fixed provider identity in today's exact bytes", async () => {
    const directory = await root();
    await publishPGliteWorkerLaunchOwner(startup(directory), fixedSelf(FIXED));
    expect(await readFile(join(directory, "launch-owner.json"), "utf8")).toBe(
      `{"revision":1,"kind":"pglite-worker-launch-owner","binding":${bindingBytes},` +
        '"processId":4242,"startTime":"987654","executable":{"path":"node","identity":{"dev":2049,"ino":131,"mode":32768}}}\n',
    );
  });

  it("refuses unavailable identity with today's text before creating the owner file", async () => {
    const directory = await root();
    await expect(
      publishPGliteWorkerLaunchOwner(startup(directory), fixedSelf(null)),
    ).rejects.toThrow(new TypeError("PGlite worker process identity is malformed"));
    await expect(lstat(join(directory, "launch-owner.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
