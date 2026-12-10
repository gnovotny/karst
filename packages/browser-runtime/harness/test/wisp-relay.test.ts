import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { relayAdmits } from "../../web/guest-relay-hosts.js";
import { probeWispRelay, startWispRelay, WispRelayProbeError } from "../src/wisp-relay.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function packet(type: number, stream: number, payload = Buffer.alloc(0)): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(5 + payload.length);
  bytes[0] = type;
  bytes.writeUInt32LE(stream, 1);
  payload.copy(bytes, 5);
  return bytes;
}

function connectPacket(stream: number, host: string, port: number): Buffer<ArrayBuffer> {
  const payload = Buffer.alloc(3 + Buffer.byteLength(host));
  payload[0] = 1;
  payload.writeUInt16LE(port, 1);
  payload.write(host, 3);
  return packet(1, stream, payload);
}

async function upstream(onConnection: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    onConnection(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { port: (server.address() as { port: number }).port, sockets };
}

async function client(options: Parameters<typeof startWispRelay>[0]) {
  const relay = await startWispRelay(options);
  cleanups.push(() => relay.close());
  const ws = new WebSocket(relay.url);
  ws.binaryType = "arraybuffer";
  const messages: Buffer[] = [];
  ws.addEventListener("message", (event) => messages.push(Buffer.from(event.data as ArrayBuffer)));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const next = async (type: number, stream: number) => {
    let message: Buffer | undefined;
    await vi.waitFor(() => {
      const index = messages.findIndex(
        (bytes) => bytes[0] === type && bytes.readUInt32LE(1) === stream,
      );
      if (index !== -1) message = messages.splice(index, 1)[0];
      expect(message).toBeDefined();
    });
    return message!.subarray(5);
  };
  expect((await next(3, 0)).readUInt32LE()).toBe(128);
  return { ws, messages, next, relay };
}

const forward = (host: string, port: number) => ({ host, port });

describe("loopback WISP relay", () => {
  it("streams data before upstream end, preserves concurrent streams, and resolves localhost through OS DNS", async () => {
    const target = await upstream((socket) => socket.on("data", (bytes) => socket.write(bytes)));
    const connection = await client({ admit: () => true, forward });
    connection.ws.send(connectPacket(1, "localhost", target.port));
    connection.ws.send(connectPacket(2, "localhost", target.port));
    connection.ws.send(packet(2, 1, Buffer.from("first")));
    connection.ws.send(packet(2, 2, Buffer.from("other")));
    expect((await connection.next(2, 1)).toString()).toBe("first");
    expect((await connection.next(2, 2)).toString()).toBe("other");
    // Both sockets remain open while their first response is delivered; no body buffering to EOF.
    expect(target.sockets.size).toBe(2);
    const body = Buffer.alloc(2 * 1024 * 1024, 0x61);
    connection.ws.send(packet(2, 1, body));
    const chunks: Buffer[] = [];
    let received = 0;
    while (received < body.length) {
      const bytes = await connection.next(2, 1);
      chunks.push(bytes);
      received += bytes.length;
    }
    expect(Buffer.concat(chunks)).toEqual(body);
    // A later chunk on the still-open stream uses the same connection.
    connection.ws.send(packet(2, 1, Buffer.from("later")));
    expect((await connection.next(2, 1)).toString()).toBe("later");
    expect(connection.relay.connects.map(({ host }) => host)).toEqual(["localhost", "localhost"]);
  });

  it("grants another bounded batch only after upstream writes drain", async () => {
    let accepted: Socket | undefined;
    const target = await upstream((socket) => {
      accepted = socket;
      socket.pause();
    });
    const connection = await client({ admit: () => true, forward });
    connection.ws.send(connectPacket(1, "127.0.0.1", target.port));
    await vi.waitFor(() => expect(accepted).toBeDefined());
    // This exceeds the loopback send buffer, so at least the last write waits for drain.
    const bytes = Buffer.alloc(64 * 1024, 0x62);
    for (let index = 0; index < 128; index += 1) connection.ws.send(packet(2, 1, bytes));
    await vi.waitFor(() =>
      expect(connection.relay.connects[0]!.firstBytes).toEqual([...bytes.subarray(0, 8)]),
    );
    expect(connection.messages.some((message) => message[0] === 3)).toBe(false);
    let received = 0;
    accepted!.on("data", (data) => {
      received += data.length;
    });
    accepted!.resume();
    expect((await connection.next(3, 1)).readUInt32LE()).toBe(128);
    connection.ws.send(packet(2, 1, Buffer.from("next")));
    await vi.waitFor(() => expect(received).toBe(128 * bytes.length + 4));
  });

  it("closes only the requested stream, and closes all upstreams when the WebSocket disconnects", async () => {
    const target = await upstream(() => {});
    const connection = await client({ admit: () => true, forward });
    for (const id of [1, 2]) connection.ws.send(connectPacket(id, "127.0.0.1", target.port));
    await vi.waitFor(() => expect(target.sockets.size).toBe(2));
    connection.ws.send(packet(4, 1, Buffer.from([2])));
    await vi.waitFor(() => expect(target.sockets.size).toBe(1));
    connection.ws.close();
    await vi.waitFor(() => expect(target.sockets.size).toBe(0));
  });

  it("cleans up live upstreams when the relay shuts down", async () => {
    const target = await upstream(() => {});
    const connection = await client({ admit: () => true, forward });
    connection.ws.send(connectPacket(1, "127.0.0.1", target.port));
    await vi.waitFor(() => expect(target.sockets.size).toBe(1));
    await connection.relay.close();
    await vi.waitFor(() => expect(target.sockets.size).toBe(0));
  });

  it("reports upstream end, refused connections and DNS failure without losing another stream", async () => {
    const target = await upstream((socket) => socket.on("data", () => socket.end("end")));
    const connection = await client({ admit: () => true, forward });
    connection.ws.send(connectPacket(1, "127.0.0.1", target.port));
    connection.ws.send(packet(2, 1, Buffer.from("finish")));
    expect((await connection.next(2, 1)).toString()).toBe("end");
    expect(await connection.next(4, 1)).toEqual(Buffer.from([2]));
    connection.ws.send(connectPacket(2, "127.0.0.1", 1));
    expect(await connection.next(4, 2)).toEqual(Buffer.from([0x44]));
    connection.ws.send(connectPacket(3, "wisp-relay-test.invalid", 443));
    expect(await connection.next(4, 3)).toEqual(Buffer.from([0x42]));
    connection.ws.send(connectPacket(4, "127.0.0.1", target.port));
    connection.ws.send(packet(2, 4, Buffer.from("finish")));
    expect((await connection.next(2, 4)).toString()).toBe("end");
  });

  it("blocks lookalikes and trailing dots before any forwarding, while admitting TypeSafe", async () => {
    const target = await upstream((socket) => socket.on("data", (bytes) => socket.write(bytes)));
    const route = vi.fn(() => ({ host: "localhost", port: target.port }));
    const connection = await client({ admit: relayAdmits, forward: route });
    for (const [index, host] of [
      "evilchatgpt.com",
      "chatgpt.com.evil.example",
      "chatgpt.com.",
      "api.typesafe.ai.",
    ].entries()) {
      connection.ws.send(connectPacket(index + 1, host, 443));
      expect(await connection.next(4, index + 1)).toEqual(Buffer.from([0x48]));
    }
    expect(route).not.toHaveBeenCalled();
    connection.ws.send(connectPacket(5, "api.typesafe.ai", 443));
    connection.ws.send(packet(2, 5, Buffer.from("allowed")));
    expect((await connection.next(2, 5)).toString()).toBe("allowed");
    expect(route).toHaveBeenCalledWith("api.typesafe.ai", 443);
  });

  it.each([
    ["the listed-host admission", relayAdmits, false],
    ["an admit-everything predicate", () => true, true],
  ])(
    "with %s, an unlisted host is %s as the client sees it, and a listed host is admitted",
    async (_name, admit, opened) => {
      const target = await upstream((socket) => socket.on("data", (bytes) => socket.write(bytes)));
      const route = vi.fn(() => ({ host: "127.0.0.1", port: target.port }));
      const connection = await client({ admit, forward: route });
      connection.ws.send(connectPacket(1, "example.org", 443));
      connection.ws.send(packet(2, 1, Buffer.from("unlisted")));
      if (opened) {
        expect((await connection.next(2, 1)).toString()).toBe("unlisted");
        expect(route).toHaveBeenCalledWith("example.org", 443);
      } else {
        // A coded CLOSE reaches the client at once: a refusal, not a stream left waiting.
        expect(await connection.next(4, 1)).toEqual(Buffer.from([0x48]));
        expect(route).not.toHaveBeenCalled();
      }
      connection.ws.send(connectPacket(2, "api.typesafe.ai", 443));
      connection.ws.send(packet(2, 2, Buffer.from("listed")));
      expect((await connection.next(2, 2)).toString()).toBe("listed");
      expect(connection.relay.connects.map(({ host, admitted }) => [host, admitted])).toEqual([
        ["example.org", opened],
        ["api.typesafe.ai", true],
      ]);
    },
  );

  it("refuses malformed CONNECT without crashing and retains the probe's first-byte refusal", async () => {
    const connection = await client({ admit: relayAdmits });
    connection.ws.send(packet(1, 1));
    expect(await connection.next(4, 1)).toEqual(Buffer.from([0x41]));
    connection.ws.send(connectPacket(2, "chatgpt.com", 443));
    connection.ws.send(packet(2, 2, Buffer.from([0x16, 0x03, 0x01])));
    expect(await connection.next(4, 2)).toEqual(Buffer.from([0x44]));
    expect(connection.relay.connects[0]!.firstBytes).toEqual([0x16, 0x03, 0x01]);
  });
});

describe("probeWispRelay", () => {
  it("resolves once a relay accepts the WebSocket upgrade", async () => {
    const relay = await startWispRelay({ admit: relayAdmits });
    cleanups.push(() => relay.close());
    await expect(probeWispRelay(relay.url, "http://127.0.0.1:4173")).resolves.toBeUndefined();
  });

  it("rejects with the status a server answers instead of upgrading, sending the page's Origin", async () => {
    const origins: (string | undefined)[] = [];
    const server = createHttpServer((request, response) => {
      origins.push(request.headers.origin);
      response.writeHead(530).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    const { port } = server.address() as { port: number };
    const refused = probeWispRelay(`ws://127.0.0.1:${port}/wisp/`, "http://127.0.0.1:4173");
    await expect(refused).rejects.toBeInstanceOf(WispRelayProbeError);
    await expect(refused).rejects.toMatchObject({
      status: 530,
      message: "answered HTTP 530 instead of upgrading",
    });
    expect(origins).toEqual(["http://127.0.0.1:4173"]);
  });

  it("rejects with no status when nothing listens", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await expect(
      probeWispRelay(`ws://127.0.0.1:${port}/`, "http://127.0.0.1:4173"),
    ).rejects.toMatchObject({
      name: "Error",
      status: undefined,
      message: expect.stringContaining("ECONNREFUSED"),
    });
  });
});
