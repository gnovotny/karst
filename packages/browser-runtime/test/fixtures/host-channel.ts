import type { FakeNodeGuest } from "./runtime.js";
import type { ChannelClient } from "../../web/protocol.js";

/** Exposes the production host's request/event API inside its shared fake Worker. */
export function hostChannel(worker: FakeNodeGuest): ChannelClient {
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const post = worker.postChannelEvent.bind(worker);
  worker.postChannelEvent = (name, value) => {
    const posted = post(name, value);
    if (posted) for (const listener of listeners.get(name) ?? []) listener(value);
    return posted;
  };
  return {
    request: (name, args) => worker.request(name, args),
    on(name, listener) {
      let entries = listeners.get(name);
      if (entries === undefined) listeners.set(name, entries = new Set());
      entries.add(listener);
      return () => { entries.delete(listener); };
    },
  };
}
