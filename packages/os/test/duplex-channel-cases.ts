// DuplexChannel behavior every implementation shares. Registered by `channel.test.ts` (native and
// in-memory) and by `browser-runtime/test/channel.test.ts` (browser runtime), which cannot be
// imported here without a platform -> browser-runtime edge.
import type { Duplex } from "node:stream";

import { describe, expect, it } from "vitest";

import type { DuplexChannel } from "../src/index.js";

export type DuplexChannelSetup = () => {
  readonly channel: DuplexChannel;
  readonly address: string;
};

function frame(payload: string): Buffer {
  const body = Buffer.from(payload, "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

function readFrames(connection: Duplex, count: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let pending = Buffer.alloc(0);
    const frames: string[] = [];
    connection.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
        const length = pending.readUInt32BE(0);
        frames.push(pending.subarray(4, 4 + length).toString("utf8"));
        pending = pending.subarray(4 + length);
      }
      if (frames.length === count) resolve(frames);
    });
    connection.once("error", reject);
  });
}

function collect(connection: Duplex): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk: string) => {
      text += chunk;
    });
    connection.once("end", () => resolve(text));
    connection.once("error", reject);
  });
}

export function describeDuplexChannelCases(
  implementations: ReadonlyArray<readonly [string, DuplexChannelSetup]>,
): void {
  describe.each(implementations)("DuplexChannel (%s)", (_name, setup) => {
    it("round-trips framed bytes in order in both directions", async () => {
      const { channel, address } = setup();
      const messages = ["alpha", "", "γ".repeat(3000), "omega"];
      const server = await channel.listen(address, {}, (connection) => {
        void readFrames(connection, messages.length).then((frames) => {
          for (const text of frames) connection.write(frame(text.toUpperCase()));
          connection.end();
        });
      });
      const client = await channel.connect(address);
      const echoed = readFrames(client, messages.length);
      for (const text of messages) client.write(frame(text));
      expect(await echoed).toEqual(messages.map((text) => text.toUpperCase()));
      client.destroy();
      await server.close();
    });

    it("keeps the accepted side writable after the peer ends when allowHalfOpen is set", async () => {
      const { channel, address } = setup();
      const server = await channel.listen(address, { allowHalfOpen: true }, (connection) => {
        void collect(connection).then((request) => {
          connection.end(`reply:${request}`);
        });
      });
      const client = await channel.connect(address);
      const reply = collect(client);
      client.end("request");
      expect(await reply).toBe("reply:request");
      await server.close();
    });

    it("ends the accepted side's writable with its readable when allowHalfOpen is unset", async () => {
      const { channel, address } = setup();
      const accepted = new Promise<Duplex>((resolve) => {
        void channel.listen(address, {}, resolve).then((server) => {
          servers.push(server);
        });
      });
      const servers: Array<{ close(): Promise<void> }> = [];
      const client = await channel.connect(address);
      const connection = await accepted;
      const ended = new Promise<void>((resolve) => connection.once("end", resolve));
      connection.resume();
      client.resume();
      client.end();
      await ended;
      await new Promise((resolve) => setImmediate(resolve));
      expect(connection.writableEnded).toBe(true);
      await Promise.all(servers.map((server) => server.close()));
    });

    it("rejects a connection to an absent address with ENOENT", async () => {
      const { channel, address } = setup();
      await expect(channel.connect(address)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("refuses a second listener on a live address with EADDRINUSE", async () => {
      const { channel, address } = setup();
      const server = await channel.listen(address, {}, () => undefined);
      await expect(channel.listen(address, {}, () => undefined)).rejects.toMatchObject({
        code: "EADDRINUSE",
      });
      await server.close();
    });

    it("surfaces a peer destroy as end-of-stream", async () => {
      const { channel, address } = setup();
      const server = await channel.listen(address, {}, (connection) => {
        connection.on("error", () => undefined);
        connection.destroy();
      });
      const client = await channel.connect(address);
      client.on("error", () => undefined);
      await new Promise<void>((resolve) => {
        client.once("close", () => resolve());
        client.resume();
      });
      await server.close();
    });
  });
}
