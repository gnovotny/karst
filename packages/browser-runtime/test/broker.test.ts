import { describe, expect, it } from "vitest";
import type { ChannelClient } from "../web/protocol.js";
import { BrokerRequestError, createBroker } from "../src/runtime/broker.js";

function channel(
  handler: (name: string, args: unknown, transfer?: readonly Transferable[]) => Promise<any>,
) {
  let listener: (value: unknown) => void = () => {};
  const client: ChannelClient = {
    request: handler,
    on(name, callback) {
      expect(name).toBe("browser-node:runtime");
      listener = callback;
      return () => {};
    },
  };
  return { broker: createBroker(client), emit: (event: unknown) => listener(event) };
}
describe("browser broker client", () => {
  it("names sandbox operations and preserves a coded refusal's repair metadata", async () => {
    const transfer = [new MessageChannel().port1];
    const seen: unknown[] = [];
    const metadata = {
      fault: "system",
      params: { subject: "unsupported" },
      repair: { id: "report-system-fault", params: { subject: "unsupported" } },
    };
    const fake = channel(async (name, args, transferred) => {
      seen.push({ name, args, transfer: transferred });
      if (name === "karst:channel.listen") return { listenerId: 7 };
      throw Object.assign(new Error("refused"), {
        code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        metadata,
      });
    });
    await expect(
      fake.broker.request("channel.listen", { address: "/a" }, transfer),
    ).resolves.toEqual({ listenerId: 7 });
    expect(seen).toEqual([{ name: "karst:channel.listen", args: { address: "/a" }, transfer }]);
    const error = await fake.broker
      .request("channel.connect", { address: "/b" })
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(BrokerRequestError);
    expect(error).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      message: "refused",
      ...metadata,
    });
    transfer[0]!.close();
  });
  it("dispatches only sandbox events and unsubscribes listeners", () => {
    const fake = channel(async () => undefined);
    const seen: unknown[] = [];
    const off = fake.broker.on("peer-gone", (event) => seen.push(event.endpoint));
    fake.emit({ t: "peer-gone", endpoint: 3 });
    fake.emit({ t: "exit", pid: 3, code: 0, signal: null });
    off();
    fake.emit({ t: "peer-gone", endpoint: 4 });
    expect(seen).toEqual([3]);
  });
  it("remembers peer-gone for late watches and excludes the page", async () => {
    const fake = channel(async () => undefined);
    const seen: string[] = [];
    fake.broker.watchPeer(5, () => seen.push("early"));
    fake.broker.watchPeer(0, () => seen.push("page"));
    fake.emit({ t: "peer-gone", endpoint: 5 });
    fake.emit({ t: "peer-gone", endpoint: 0 });
    fake.broker.watchPeer(5, () => seen.push("late"));
    const off = fake.broker.watchPeer(5, () => seen.push("cancelled"));
    off();
    expect(seen).toEqual(["early"]);
    await Promise.resolve();
    expect(seen).toEqual(["early", "late"]);
  });
  it("preserves a native clone failure without inventing a sandbox code", async () => {
    const failure = new DOMException("not cloneable", "DataCloneError");
    const fake = channel(async () => {
      throw failure;
    });
    await expect(fake.broker.request("channel.listen", { address: "/a" })).rejects.toBe(failure);
  });
});
