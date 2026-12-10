import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import type { LaunchedProcess } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";
import { expect, it } from "vitest";

import { launchPgliteWorker } from "../src/pglite-infrastructure.js";

const exitOf = (child: LaunchedProcess) =>
  child.exit.then((state) => [state.code, state.signal] as const);

/** The readiness channel's lines in order: the launch-owner notice, then readiness. */
function readinessLines(readiness: Readable, stderr: () => string): () => Promise<unknown> {
  let buffered = "";
  const waiting: Array<{ resolve: (line: unknown) => void; reject: (error: Error) => void }> = [];
  let ended: Error | undefined;
  const drain = (): void => {
    for (
      let newline = buffered.indexOf("\n");
      newline >= 0 && waiting.length > 0;
      newline = buffered.indexOf("\n")
    ) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      waiting.shift()!.resolve(JSON.parse(line) as unknown);
    }
    if (ended !== undefined) for (const waiter of waiting.splice(0)) waiter.reject(ended);
  };
  readiness.setEncoding("utf8");
  readiness.on("data", (chunk: string) => {
    buffered += chunk;
    drain();
  });
  readiness.once("error", (error) => {
    ended = error;
    drain();
  });
  readiness.once("end", () => {
    ended = new Error(`worker readiness ended: ${stderr()}`);
    drain();
  });
  return () =>
    new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      drain();
    });
}

it("closes its database and socket when the parent cannot receive readiness", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-pglite-worker-"));
  const startupPath = join(root, "startup.json");
  const launchOwnerPath = join(root, "launch-owner.json");
  const socketPath = join(root, "sockets", "pglite.sock");
  const token = "1".repeat(32);
  await writeFile(
    startupPath,
    JSON.stringify({
      revision: 1,
      dataDir: join(root, "data"),
      socketsDirectory: join(root, "sockets"),
      socketPath,
      launchOwnerPath,
      readinessPath: join(root, "readiness.json"),
      binding: {
        revision: 1,
        projectInstanceId: "local-app:worker-test",
        incarnation: "1",
        token,
        manifestDigest: `b3:${"2".repeat(32)}`,
      },
    }),
  );
  const entry = fileURLToPath(
    new URL(
      "../../../.karst/test-fixtures/project-service-runtime/dist/pglite-worker.js",
      import.meta.url,
    ),
  );
  const { child, gate, lifeline, readiness } = launchPgliteWorker(nodeProcessLauncher, {
    childEntryPath: entry,
    startupPath,
  });
  const exit = exitOf(child);
  let stderr = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-2_000);
  });
  gate.on("error", () => undefined);
  lifeline.on("error", () => undefined);
  const nextLine = readinessLines(readiness, () => stderr);
  try {
    await expect(nextLine()).resolves.toEqual({
      revision: 1,
      kind: "pglite-worker-launch-owner-published",
      processId: child.processId,
    });
    expect(JSON.parse(await readFile(launchOwnerPath, "utf8"))).toMatchObject({
      processId: child.processId,
    });
    // Keep the parent lifeline open. The readiness write itself must close the
    // worker's handles; merely setting exitCode cannot stop a listening server.
    readiness.destroy();
    gate.end(`${token}\n`);
    const exited = await Promise.race([
      exit,
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), 12_000).unref();
      }),
    ]);
    if (exited === null) {
      const socketPresent = await lstat(socketPath).then(
        () => true,
        () => false,
      );
      throw new Error(`worker did not exit; socketPresent=${socketPresent}; stderr=${stderr}`);
    }
    const [code, signal] = exited;
    expect({ code, signal }, stderr).toEqual({ code: 1, signal: null });
    expect(stderr).toMatch(/EPIPE|broken pipe/u);
    expect(stderr).not.toContain("app-host");
    await expect(lstat(socketPath)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    gate.destroy();
    lifeline.destroy();
    readiness.destroy();
    child.kill("SIGKILL");
    await exit;
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

// Committed data surviving a lifeline-ended worker and its exact reopen under a new incarnation is
// pglite-infrastructure "restarts one persistent database under a new worker incarnation…"; this
// case keeps the worker's own clean exit (code 0, socket removed) on parent lifeline loss.
it("exits cleanly and removes its socket on parent lifeline loss", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-pglite-worker-lifeline-"));
  const socketPath = join(root, "sockets", "pglite.sock");
  const launchOwnerPath = join(root, "launch-owner.json");
  const entry = fileURLToPath(
    new URL(
      "../../../.karst/test-fixtures/project-service-runtime/dist/pglite-worker.js",
      import.meta.url,
    ),
  );
  const children: LaunchedProcess[] = [];

  const launch = async (incarnation: string) => {
    const token = incarnation.repeat(32);
    const binding = Object.freeze({
      revision: 1 as const,
      projectInstanceId: "local-app:worker-lifeline-test",
      incarnation,
      token,
      manifestDigest: `b3:${"3".repeat(32)}` as const,
    });
    const startupPath = join(root, `startup-${incarnation}.json`);
    await writeFile(
      startupPath,
      JSON.stringify({
        revision: 1,
        dataDir: join(root, "data"),
        socketsDirectory: join(root, "sockets"),
        socketPath,
        launchOwnerPath,
        readinessPath: join(root, `readiness-${incarnation}.json`),
        binding,
      }),
    );
    const { child, gate, lifeline, readiness } = launchPgliteWorker(nodeProcessLauncher, {
      childEntryPath: entry,
      startupPath,
    });
    children.push(child);
    gate.on("error", () => undefined);
    lifeline.on("error", () => undefined);
    const exit = exitOf(child);
    let stderr = "";
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-2_000);
    });
    const nextLine = readinessLines(readiness, () => stderr);
    await expect(nextLine()).resolves.toMatchObject({
      kind: "pglite-worker-launch-owner-published",
      processId: child.processId,
    });
    expect(JSON.parse(await readFile(launchOwnerPath, "utf8"))).toMatchObject({
      processId: child.processId,
    });
    gate.end(`${token}\n`);
    await expect(nextLine()).resolves.toMatchObject({ revision: 1, kind: "pglite-worker-ready" });
    return Object.freeze({ binding, child, gate, lifeline, readiness, exit, stderr: () => stderr });
  };

  try {
    const first = await launch("1");
    if (
      process.platform === "linux" &&
      process.allowedNodeEnvironmentFlags.has("--experimental-ffi")
    ) {
      // The idle worker trims free malloc through `node:ffi`, which loads only with this flag.
      const environ = await readFile(`/proc/${first.child.processId}/environ`, "utf8");
      expect(
        environ
          .split("\0")
          .find((entry) => entry.startsWith("NODE_OPTIONS="))
          ?.split(/[=\s]/u),
      ).toContain("--experimental-ffi");
    }
    first.lifeline.destroy();
    await expect(
      Promise.race([
        first.exit,
        new Promise<null>((resolve) => {
          setTimeout(() => resolve(null), 12_000).unref();
        }),
      ]),
    ).resolves.toEqual([0, null]);
    await expect(lstat(socketPath)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    for (const child of children) {
      if (child.kill("SIGKILL")) await child.exit;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
