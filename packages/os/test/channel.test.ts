import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { nodeDuplexChannel, nodeProcessLauncher } from "../src/node/index.js";
import { createMemoryDuplexChannel } from "../src/testing/index.js";
import { describeDuplexChannelCases, type DuplexChannelSetup } from "./duplex-channel-cases.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const implementations: ReadonlyArray<readonly [string, DuplexChannelSetup]> = [
  [
    "node unix socket",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "karst-platform-channel-"));
      directories.push(directory);
      return { channel: nodeDuplexChannel, address: join(directory, "s") };
    },
  ],
  ["in-memory", () => ({ channel: createMemoryDuplexChannel(), address: "test-address" })],
];

describeDuplexChannelCases(implementations);

describe("DuplexChannel peer failure", () => {
  it.each(implementations)(
    "%s: a peer destroy fails a write blocked on backpressure",
    async (_name, setup) => {
      const { channel, address } = setup();
      let serverSide: Duplex | undefined;
      const writeFailed = new Promise<unknown>((resolve) => {
        void channel
          .listen(address, {}, (connection) => {
            serverSide = connection;
            connection.on("error", resolve);
            const chunk = Buffer.alloc(64 * 1024, 1);
            const pump = (): void => {
              while (connection.write(chunk)) {
                /* fill until backpressure */
              }
              connection.once("drain", pump);
            };
            pump();
          })
          .then((server) => {
            servers.push(server);
          });
      });
      const servers: Array<{ close(): Promise<void> }> = [];
      const client = await channel.connect(address);
      await new Promise((resolve) => setTimeout(resolve, 50));
      client.destroy();
      expect(await writeFailed).toMatchObject({
        code: expect.stringMatching(/^(EPIPE|ECONNRESET)$/u),
      });
      await new Promise<void>((resolve) =>
        serverSide!.closed ? resolve() : serverSide!.once("close", () => resolve()),
      );
      await Promise.all(servers.map((server) => server.close()));
    },
  );
});

describe("DuplexChannel (node unix socket) stale address", () => {
  it("rejects a connection to a socket whose listener died with ECONNREFUSED", async () => {
    const directory = mkdtempSync(join(tmpdir(), "karst-platform-channel-"));
    directories.push(directory);
    const address = join(directory, "s");
    const launched = nodeProcessLauncher.launch({
      program: { kind: "executable", path: process.execPath },
      args: [
        "-e",
        `require("node:net").createServer().listen(${JSON.stringify(address)}, () => process.stdout.write("ready\\n"))`,
      ],
      stdout: "pipe",
    });
    await new Promise<void>((resolve) => launched.stdout!.once("data", () => resolve()));
    launched.kill("SIGKILL");
    await launched.exit;
    await expect(nodeDuplexChannel.connect(address)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  }, 20_000);
});

describe("DuplexChannel (node unix socket) peer process exit", () => {
  it("ends the accepted connection and fails later writes when the peer process is killed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "karst-platform-channel-"));
    directories.push(directory);
    const address = join(directory, "s");
    const accepted = new Promise<Duplex>((resolve) => {
      void nodeDuplexChannel.listen(address, { allowHalfOpen: true }, resolve).then((server) => {
        servers.push(server);
      });
    });
    const servers: Array<{ close(): Promise<void> }> = [];
    const launched = nodeProcessLauncher.launch({
      program: { kind: "executable", path: process.execPath },
      args: [
        "-e",
        `require("node:net").connect(${JSON.stringify(address)}, function () { this.write("hello"); })`,
      ],
    });
    const connection = await accepted;
    const ended = new Promise<void>((resolve) => connection.once("end", resolve));
    expect(String((await once(connection, "data"))[0])).toBe("hello");
    connection.resume();
    launched.kill("SIGKILL");
    await launched.exit;
    await ended;
    const failed = new Promise<unknown>((resolve) => connection.once("error", resolve));
    const write = (): void => {
      if (!connection.destroyed) connection.write("late", () => setTimeout(write, 10));
    };
    write();
    expect(await failed).toMatchObject({ code: expect.stringMatching(/^(EPIPE|ECONNRESET)$/u) });
    await Promise.all(servers.map((server) => server.close()));
  }, 20_000);
});
