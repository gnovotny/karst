import { once } from "node:events";
import type { Duplex } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import { describeDuplexChannelCases } from "../../os/test/duplex-channel-cases.js";
import { createLinkCounts } from "../web/protocol.js";
import { channelClient, type TestRequest as BrokerRequest } from "./fixtures/channel-client.js";
import { createBroker, type Broker } from "../src/runtime/broker.js";
import { createDuplexChannel } from "../src/runtime/channel.js";

/**
 * The page's channel registry in this thread: one broker port per process (its
 * endpoint id is its pid), `channel.listen`/`unlisten`/`connect` with a counter pair per
 * connection, `accept` to the listener. `exit(pid)` does what the page does when a Worker ended:
 * it drops the process's addresses and broadcasts `peer-gone` and `exited`. The dead process's
 * connection ports stay open and fire no `close`, as in Chrome, so nothing but `peer-gone` and the
 * counters tells a peer. With `deferAccepts`, accepts wait for `exit` (or `flushAccepts`), which
 * posts them right before `peer-gone`: the listener then learns that its peer is gone before any
 * of the peer's queued bytes arrive.
 */
function createFakePage({ deferAccepts = false } = {}) {
  const ports = new Map<number, MessagePort>();
  /** Ports delivered to each process, as the Worker holding them would; closed only by `close()`. */
  const held: MessagePort[] = [];
  const listeners = new Map<string, { readonly pid: number; readonly listenerId: number }>();
  const deferred: Array<() => void> = [];
  let nextId = 1;
  const flushAccepts = (): void => {
    for (const post of deferred.splice(0)) post();
  };
  const attach = (pid: number): Broker => {
    const { port1: worker, port2: page } = new MessageChannel();
    ports.set(pid, page);
    held.push(worker);
    worker.addEventListener("message", ({ data }: MessageEvent) => {
      const port =
        (data as { port?: unknown; value?: { port?: unknown } }).port ?? data.value?.port;
      if (port !== undefined) held.push(port as MessagePort);
    });
    page.onmessage = ({ data }: MessageEvent<BrokerRequest>) => {
      const reply = (value: unknown, transfer: Transferable[] = []): void =>
        page.postMessage({ id: data.id, ok: true, value }, transfer);
      const refuse = (code: string): void =>
        page.postMessage({
          id: data.id,
          ok: false,
          error: { code, message: `${data.op} ${code}` },
        });
      if (data.op === "channel.listen") {
        if (listeners.has(data.address)) return refuse("EADDRINUSE");
        const listenerId = nextId++;
        listeners.set(data.address, { pid, listenerId });
        return reply({ listenerId });
      }
      if (data.op === "channel.unlisten") {
        for (const [address, row] of listeners)
          if (row.listenerId === data.listenerId) listeners.delete(address);
        return reply(undefined);
      }
      if (data.op === "channel.connect") {
        const listener = listeners.get(data.address);
        if (listener === undefined) return refuse("ENOENT");
        const { port1, port2 } = new MessageChannel();
        const counts = createLinkCounts();
        const connectionId = nextId++;
        const acceptPort = ports.get(listener.pid)!;
        const post = (): void =>
          acceptPort.postMessage(
            {
              t: "accept",
              listenerId: listener.listenerId,
              connectionId,
              peerPid: pid,
              peer: pid,
              port: port2,
              counts,
            },
            [port2],
          );
        if (deferAccepts) deferred.push(post);
        else post();
        return reply(
          { connectionId, peerPid: listener.pid, peer: listener.pid, port: port1, counts },
          [port1],
        );
      }
      return refuse("EINVAL");
    };
    return createBroker(channelClient(worker));
  };
  return {
    attach,
    flushAccepts,
    /** The process ended: the page drops its addresses and broadcasts `peer-gone` and `exited`. */
    exit(pid: number): void {
      flushAccepts();
      for (const [address, row] of listeners) if (row.pid === pid) listeners.delete(address);
      ports.get(pid)?.close();
      ports.delete(pid);
      for (const port of ports.values()) {
        port.postMessage({ t: "peer-gone", endpoint: pid });
        port.postMessage({ t: "exited", pid });
      }
    },
    /** Posts a page event to a process, as the page would. */
    post(pid: number, event: unknown, transfer: Transferable[] = []): void {
      ports.get(pid)!.postMessage(event, transfer);
    },
    close(): void {
      for (const port of ports.values()) port.close();
      ports.clear();
      for (const port of held.splice(0)) port.close();
    },
  };
}

/** Counts outstanding event-loop holds, so a test can assert none leaks. */
function countingHold() {
  let live = 0;
  return {
    get live() {
      return live;
    },
    hold: () => {
      live += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        live -= 1;
      };
    },
  };
}

const pages: Array<ReturnType<typeof createFakePage>> = [];
afterEach(() => {
  for (const page of pages.splice(0)) page.close();
});

function processes(...pids: number[]) {
  return processesWith({}, ...pids);
}

function processesWith(options: Parameters<typeof createFakePage>[0], ...pids: number[]) {
  const page = createFakePage(options);
  pages.push(page);
  const holds = countingHold();
  const channels = pids.map((pid) => {
    const broker = page.attach(pid);
    return createDuplexChannel({ broker: () => broker, hold: holds.hold });
  });
  return { page, holds, channels };
}

describeDuplexChannelCases([
  [
    "runtime message ports",
    () => ({
      channel: processes(1).channels[0]!,
      address: "/project/.karst/sockets/control.sock",
    }),
  ],
]);

function accept(
  channel: ReturnType<typeof processes>["channels"][number],
  address: string,
  allowHalfOpen = true,
) {
  const accepted: Duplex[] = [];
  const next = (): Promise<Duplex> =>
    new Promise((resolve) => {
      const poll = (): void => {
        const value = accepted.shift();
        if (value === undefined) setImmediate(poll);
        else resolve(value);
      };
      poll();
    });
  const server = channel.listen(address, { allowHalfOpen }, (connection) => {
    accepted.push(connection);
  });
  return { server, next };
}

describe("browser DuplexChannel", () => {
  it("ends a connection whose peer process exited and fails later writes with EPIPE", async () => {
    const {
      page,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    outbound.write("before-exit");
    const connection = await next();
    const ended = once(connection, "end");
    expect(String((await once(connection, "data"))[0])).toBe("before-exit");
    page.exit(3);
    await ended;
    const failed = once(connection, "error");
    connection.write("late");
    expect((await failed)[0]).toMatchObject({ code: "EPIPE" });
    await (await server).close();
  });

  it("keeps half-closed connections writable and closes both ends without a reset", async () => {
    const {
      holds,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    const connection = await next();
    const reply: Buffer[] = [];
    outbound.on("data", (chunk: Buffer) => reply.push(chunk));
    outbound.end("request");
    const request: Buffer[] = [];
    connection.on("data", (chunk: Buffer) => request.push(chunk));
    await once(connection, "end");
    expect(Buffer.concat(request).toString()).toBe("request");
    expect(connection.writable).toBe(true);
    connection.end("reply");
    await Promise.all([once(outbound, "close"), once(connection, "close")]);
    expect(Buffer.concat(reply).toString()).toBe("reply");
    await (await server).close();
    expect(holds.live).toBe(0);
  });

  it("ends the peer on a reset and fails the peer's later writes with EPIPE", async () => {
    const {
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    const connection = await next();
    const ended = once(connection, "end");
    connection.resume();
    outbound.destroy();
    await ended;
    const failed = once(connection, "error");
    connection.write("after-reset");
    expect((await failed)[0]).toMatchObject({ code: "EPIPE" });
    await (await server).close();
  });

  it("withdraws the address on close, then waits for accepted connections to close", async () => {
    const {
      holds,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    const running = await server;
    const outbound = await client!.connect("/a");
    const connection = await next();
    let closed = false;
    const closing = running.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(client!.connect("/a")).rejects.toMatchObject({ code: "ENOENT" });
    expect(closed).toBe(false);
    connection.destroy();
    await closing;
    outbound.destroy();
    await once(outbound, "close");
    expect(holds.live).toBe(0);
  });

  it("rejects with ETIMEDOUT when the page does not answer in time, and resets a late port", async () => {
    const { port1: worker, port2: page } = new MessageChannel();
    let lateRequest: BrokerRequest | undefined;
    page.onmessage = ({ data }: MessageEvent<BrokerRequest>) => {
      lateRequest = data;
    };
    const holds = countingHold();
    const broker = createBroker(channelClient(worker));
    const channel = createDuplexChannel({ broker: () => broker, hold: holds.hold });
    await expect(channel.connect("/slow", { timeoutMs: 20 })).rejects.toMatchObject({
      code: "ETIMEDOUT",
    });
    const { port1, port2 } = new MessageChannel();
    const reset = new Promise<unknown>((resolve) => {
      port2.onmessage = ({ data }) => resolve(data);
    });
    page.postMessage(
      {
        id: lateRequest!.id,
        ok: true,
        value: { connectionId: 1, peerPid: 2, peer: 2, port: port1, counts: createLinkCounts() },
      },
      [port1],
    );
    expect(await reset).toEqual({ t: "rst" });
    expect(holds.live).toBe(0);
    port2.close();
    worker.close();
  });

  it("delivers every byte a peer wrote before its process exited, then end", async () => {
    const {
      page,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    outbound.end("x".repeat(10));
    await new Promise((resolve) => setImmediate(resolve));
    page.exit(3);
    const connection = await next();
    const ended = once(connection, "end");
    const chunks: Buffer[] = [];
    connection.on("data", (chunk: Buffer) => chunks.push(chunk));
    await ended;
    expect(Buffer.concat(chunks).toString()).toBe("x".repeat(10));
    connection.end();
    await (await server).close();
  });

  it("delivers every byte of a dead peer whose peer-gone overtook them, then end-of-stream", async () => {
    const {
      page,
      channels: [listener, client],
    } = processesWith({ deferAccepts: true }, 2, 3);
    const accepted: Duplex[] = [];
    const server = await listener!.listen("/a", { allowHalfOpen: true }, (connection) => {
      accepted.push(connection);
    });
    const outbound = await client!.connect("/a");
    const sent = Array.from({ length: 50 }, (_, index) => `chunk-${index};`);
    for (const chunk of sent) outbound.write(chunk);
    await new Promise((resolve) => setImmediate(resolve));
    // The accept and the peer-gone are queued together: the listener knows the peer is gone before
    // a single one of its bytes was delivered.
    page.exit(3);
    const connection = await new Promise<Duplex>((resolve) => {
      const poll = (): void => {
        if (accepted[0] === undefined) setImmediate(poll);
        else resolve(accepted[0]);
      };
      poll();
    });
    const chunks: Buffer[] = [];
    connection.on("data", (chunk: Buffer) => chunks.push(chunk));
    await once(connection, "end");
    expect(Buffer.concat(chunks).toString()).toBe(sent.join(""));
    const failed = once(connection, "error");
    connection.write("late");
    expect((await failed)[0]).toMatchObject({ code: "EPIPE" });
    await server.close();
  });

  it("ignores the peer-gone of another endpoint", async () => {
    const {
      page,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    const connection = await next();
    page.post(2, { t: "peer-gone", endpoint: 9 });
    outbound.write("still-open");
    expect(String((await once(connection, "data"))[0])).toBe("still-open");
    outbound.end();
    await once(connection, "end");
    connection.end();
    await (await server).close();
  });

  it("ends the connection when a peer vanishes without end or reset", async () => {
    const {
      page,
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    outbound.write("partial");
    const connection = await next();
    const chunks: Buffer[] = [];
    connection.on("data", (chunk: Buffer) => chunks.push(chunk));
    page.exit(3);
    await once(connection, "end");
    expect(Buffer.concat(chunks).toString()).toBe("partial");
    const failed = once(connection, "error");
    connection.write("late");
    expect((await failed)[0]).toMatchObject({ code: "EPIPE" });
    await (await server).close();
  });

  it("fails writes with EPIPE after a reset that follows the peer's end", async () => {
    const {
      channels: [listener, client],
    } = processes(2, 3);
    const { server, next } = accept(listener!, "/a");
    await server;
    const outbound = await client!.connect("/a");
    const connection = await next();
    const ended = once(connection, "end");
    connection.resume();
    outbound.end();
    await ended;
    expect(connection.writable).toBe(true);
    outbound.destroy();
    await once(outbound, "close");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const failed = once(connection, "error");
    connection.write("after-reset");
    expect((await failed)[0]).toMatchObject({ code: "EPIPE" });
    await (await server).close();
  });

  it("resets an accept that arrives after the listener closed", async () => {
    const {
      page,
      holds,
      channels: [listener],
    } = processes(2);
    const { server } = accept(listener!, "/a");
    const running = await server;
    await running.close();
    const { port1, port2 } = new MessageChannel();
    const reset = new Promise<unknown>((resolve) => {
      port1.onmessage = ({ data }) => resolve(data);
    });
    page.post(
      2,
      {
        t: "accept",
        listenerId: 1,
        connectionId: 9,
        peerPid: 3,
        peer: 3,
        port: port2,
        counts: createLinkCounts(),
      },
      [port2],
    );
    expect(await reset).toEqual({ t: "rst" });
    expect(holds.live).toBe(0);
    port1.close();
  });
});
