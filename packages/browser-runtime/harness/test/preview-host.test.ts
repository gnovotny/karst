import { afterEach, describe, expect, it, vi } from "vitest";
import { connectLocalPreviewHost, createPreviewHost } from "../../src/preview-host.js";

afterEach(() => vi.unstubAllGlobals());

type Message = Record<string, unknown>;
class Port {
  other?: Port;
  closed = false;
  sent: { data: Message; ports: Port[] }[] = [];
  listener?: (event: { data: Message; ports: Port[] }) => void;
  postMessage(data: Message, ports: Port[] = []) {
    if (this.closed) return;
    this.sent.push({ data, ports });
    this.other?.listener?.({ data, ports });
  }
  addEventListener(_type: string, listener: NonNullable<Port["listener"]>) {
    this.listener = listener;
  }
  start() {}
  close() {
    this.closed = true;
  }
}
class Channel {
  port1 = new Port();
  port2 = new Port();
  constructor() {
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}
function fixture(originMode: "single" | "separate" = "single") {
  let recover: ((event: { data: Message; ports: Port[] }) => void) | undefined;
  const sent: { data: Message; ports: Port[] }[] = [];
  const worker = {
    state: "activated",
    scriptURL: `http://host/host/preview/service-worker.js?originMode=${originMode}`,
    postMessage(data: Message, ports: Port[]) {
      sent.push({ data, ports });
    },
  };
  const registration = { active: worker };
  const register = vi.fn(async () => registration);
  const scope = {
    MessageChannel: Channel,
    navigator: {
      serviceWorker: {
        addEventListener(_type: string, listener: typeof recover) {
          recover = listener;
        },
        getRegistration: async () => registration,
        register,
      },
    },
  };
  const host = createPreviewHost(
    scope as unknown as typeof globalThis,
    originMode,
    "/host/preview/",
  );
  const owner = new Channel();
  const messages: Message[] = [];
  owner.port1.addEventListener("message", ({ data }) => {
    messages.push(data);
  });
  const recoverOwner = (worker = "restarted") => {
    const reply = new Channel();
    recover?.({ data: { type: "karst-preview:http-recover", worker }, ports: [reply.port1] });
    return reply.port1.sent[0]!;
  };
  return { host, worker, register, sent, owner, messages, recoverOwner };
}

describe("SDK persistent HTTP host role", () => {
  it.each(["single", "separate"] as const)(
    "registers %s layout with a replaceable bridge and retains its owner port",
    async (mode) => {
      const f = fixture(mode);
      await f.host.ready();
      expect(f.register).toHaveBeenCalledWith(
        `/host/preview/service-worker.js?originMode=${mode}`,
        {
          scope: "/",
          type: "module",
          updateViaCache: "none",
        },
      );
      f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
        f.owner.port2 as unknown as MessagePort,
      ]);
      await vi.waitFor(() => expect(f.sent).toHaveLength(1));
      const bridge = f.sent[0]!.ports[0]!;
      expect(bridge).not.toBe(f.owner.port2);
      bridge.postMessage({ type: "karst-preview:http-ready", serverId: "server" });
      const recovered = f.recoverOwner();
      expect(recovered.data).toEqual({ serverId: "server" });
      expect(recovered.ports[0]).not.toBe(bridge);
      expect(f.owner.port2.closed).toBe(false);
      f.owner.port1.postMessage({ type: "karst-preview:http-close", serverId: "server" });
      expect(f.owner.port2.closed).toBe(true);
      expect(f.recoverOwner().data).toEqual({ serverId: null });
    },
  );

  // The registration's scope is the whole origin, so another image's page (another tab, or this
  // origin before a redeploy) may have left its worker there. This host uses only its own image's.
  it("registers its own image's worker in place of an active worker of another image", async () => {
    const f = fixture();
    f.worker.scriptURL =
      "http://host/host/image/old/host/preview/service-worker.js?originMode=single";
    const own = {
      ...f.worker,
      scriptURL: "http://host/host/preview/service-worker.js?originMode=single",
    };
    f.register.mockImplementation(async () => ({ active: own }));
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.register).toHaveBeenCalledWith(
      "/host/preview/service-worker.js?originMode=single",
      expect.objectContaining({ scope: "/" }),
    );
  });

  // `register` rejects when the worker's script did not load (a 404 from a site without the image).
  it("marks a registration whose worker script did not load", async () => {
    const f = fixture();
    const failure = new TypeError("A bad HTTP response code (404) was received");
    f.register.mockRejectedValueOnce(failure);
    await expect(f.host.ready()).rejects.toMatchObject({
      message: failure.message,
      workerScriptUnavailable: true,
    });
  });

  it("cancels outstanding streams when replacing a lost bridge, then forwards over its successor", async () => {
    const f = fixture();
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    const first = f.sent[0]!.ports[0]!;
    first.postMessage({ type: "karst-preview:http-ready", serverId: "server" });
    first.postMessage({
      type: "karst-preview:http-request",
      serverId: "server",
      requestId: "old-stream",
    });
    const recovered = f.recoverOwner();
    expect(f.messages.at(-1)).toEqual({
      type: "karst-preview:http-cancel",
      serverId: "server",
      requestId: "old-stream",
    });
    const successor = recovered.ports[0]!;
    successor.postMessage({
      type: "karst-preview:http-request",
      serverId: "server",
      requestId: "new-request",
    });
    const response = {
      type: "karst-preview:http-headers",
      serverId: "server",
      requestId: "new-request",
      status: 200,
    };
    f.owner.port1.postMessage(response);
    expect(successor.other?.sent.at(-1)?.data).toEqual(response);
    f.owner.port1.postMessage({ type: "karst-preview:http-close", serverId: "server" });
  });

  it("keeps the bridge of the worker instance that already holds the route", async () => {
    const f = fixture();
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    const bridge = f.sent[0]!.ports[0]!;
    bridge.postMessage({ type: "karst-preview:http-ready", serverId: "server", worker: "one" });
    // An ask this instance sent before it registered the route can arrive after its ready message.
    const crossed = f.recoverOwner("one");
    expect(crossed.data).toEqual({ serverId: "server" });
    expect(crossed.ports).toEqual([]);
    expect(f.sent[0]!.ports[0]!.other!.closed).toBe(false);
    // A restarted instance holds no bridge, so it gets a new one.
    const restarted = f.recoverOwner("two");
    expect(restarted.data).toEqual({ serverId: "server" });
    expect(restarted.ports).toHaveLength(1);
  });

  it("refuses a second server while its route is accepted, without asking the worker", async () => {
    const f = fixture();
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    f.sent[0]!.ports[0]!.postMessage({ type: "karst-preview:http-ready", serverId: "server" });
    const second = new Channel();
    const refusals: Message[] = [];
    second.port1.addEventListener("message", ({ data }) => refusals.push(data));
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "next" }, [
      second.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() =>
      expect(refusals).toEqual([
        {
          type: "karst-preview:http-error",
          serverId: "next",
          error: "this service worker already exposes another guest server",
        },
      ]),
    );
    expect(f.sent).toHaveLength(1);
    expect(second.port2.closed).toBe(true);
  });

  it("returns a registration failure without retaining a broken owner route", async () => {
    const f = fixture();
    f.worker.postMessage = () => {
      throw new Error("worker registration transport failed");
    };
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() =>
      expect(f.messages[0]).toMatchObject({
        type: "karst-preview:http-error",
        error: "worker registration transport failed",
      }),
    );
    expect(f.owner.port2.closed).toBe(true);
    expect(f.recoverOwner().data).toEqual({ serverId: null });
  });

  it("keeps a live owner after a request-scoped HTTP error and releases rejected registration", async () => {
    const f = fixture();
    f.host.postMessage({ type: "karst-preview:http-register", serverId: "server" }, [
      f.owner.port2 as unknown as MessagePort,
    ]);
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    const bridge = f.sent[0]!.ports[0]!;
    bridge.postMessage({ type: "karst-preview:http-ready", serverId: "server" });
    bridge.postMessage({
      type: "karst-preview:http-error",
      serverId: "server",
      requestId: "request",
      error: "TCP ended",
    });
    expect(f.recoverOwner().data).toEqual({ serverId: "server" });
    const current = f.recoverOwner().ports[0]!;
    current.postMessage({
      type: "karst-preview:http-error",
      serverId: "server",
      error: "another guest server",
    });
    expect(f.owner.port2.closed).toBe(true);
    expect(f.recoverOwner().data).toEqual({ serverId: null });
  });
});

it("recognizes a top launcher after its URL mirrors a guest path, and excludes project frames", async () => {
  vi.stubGlobal("top", globalThis);
  vi.stubGlobal("document", { documentElement: { hasAttribute: () => false } });
  await expect(connectLocalPreviewHost("http://host", "/host/preview/")).rejects.toThrow(
    "top-level launcher",
  );
  vi.stubGlobal("document", {
    documentElement: { hasAttribute: (name: string) => name === "data-page-screen" },
  });
  vi.stubGlobal("top", {});
  await expect(connectLocalPreviewHost("http://host", "/host/preview/")).rejects.toThrow(
    "top-level launcher",
  );
  vi.stubGlobal("top", globalThis);
  vi.stubGlobal("location", { pathname: "/projects/one", origin: "http://host" });
  const worker = {
    state: "activated",
    scriptURL: "http://host/host/preview/service-worker.js?originMode=single",
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      addEventListener() {},
      getRegistration: async () => ({ active: worker }),
      register: async () => ({ active: worker }),
    },
  });
  expect(await connectLocalPreviewHost("http://host", "/host/preview/")).toMatchObject({
    origin: "http://host",
  });
});
