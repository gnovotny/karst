// A test channel adapter for existing page fakes; production serialization belongs to browser-node.
import type { ChannelClient } from "../../web/protocol.js";
interface Port {
  postMessage(value: unknown, transfer?: readonly any[]): void;
  addEventListener(name: "message", listener: any): void;
  start(): void;
}
export type TestRequest = { readonly id: number; readonly op: string } & Record<string, any>;
export function channelClient(port: Port, hold: () => () => void = () => () => {}): ChannelClient {
  let nextId = 1;
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; release(): void }>();
  const listeners = new Set<(value: unknown) => void>();
  port.addEventListener("message", ({ data }: MessageEvent) => {
    if (data?.t !== undefined) { for (const listener of listeners) listener(data); return; }
    const request = pending.get(data.id);
    if (request === undefined) return;
    pending.delete(data.id); request.release();
    if (data.ok) request.resolve(data.value);
    else request.reject(Object.assign(new Error(data.error.message), data.error));
  });
  port.start();
  return {
    request(name, args, transfer = []) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        const release = hold();
        pending.set(id, { resolve, reject, release });
        try { port.postMessage({ id, op: name.slice(name.indexOf(":") + 1), ...args as object }, transfer); }
        catch (error) { pending.delete(id); release(); reject(error); }
      });
    },
    on(name, listener) {
      if (name !== "browser-node:runtime") throw new Error("unexpected event namespace " + name);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
