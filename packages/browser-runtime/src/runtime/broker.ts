// Typed sandbox operations over the one per-realm browser-node channel facade.
import {
  createBrokerClient,
  type BrokerClient,
  type BrokerError,
  type BrowserProcess,
  type ChannelClient,
} from "../../web/protocol.js";

/** A sandbox refusal, including typed repair metadata carried opaquely by browser-node. */
export class BrokerRequestError extends Error {
  readonly code: string;
  readonly fault: "system" | "user" | undefined;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly repair?: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>;
  constructor(error: BrokerError) {
    super(error.message);
    this.name = "BrokerRequestError";
    this.code = error.code;
    this.fault = error.metadata?.fault;
    this.params = error.metadata?.params;
    this.repair = error.metadata?.repair;
  }
}

export type Broker = BrokerClient;

/** Tests supply a channel; boot supplies the same facade used by process-wide fetch. */
export function createBroker(channel: ChannelClient): Broker {
  return typedBroker(createBrokerClient(channel));
}

function typedBroker(client: BrokerClient): Broker {
  return Object.freeze({
    ...client,
    request: async (op, args, transfer) => {
      try {
        return await client.request(op, args, transfer);
      } catch (error) {
        if (typeof (error as BrokerError)?.code === "string")
          throw new BrokerRequestError(error as BrokerError);
        throw error;
      }
    },
  } satisfies Broker);
}

export function watchPeer(broker: Broker, peer: number, onGone: () => void): () => void {
  return broker.watchPeer(peer, onGone);
}

let current: Broker | undefined;
export function broker(): Broker {
  const layer = runtimeLayer();
  return (current ??= typedBroker(layer.broker));
}
function runtimeLayer(): { readonly broker: BrokerClient; readonly process: BrowserProcess } {
  const layer = (
    globalThis as { __browserRuntime?: { broker: BrokerClient; process: BrowserProcess } }
  ).__browserRuntime;
  if (layer?.process === undefined) throw new Error("browser runtime process state is unavailable");
  return layer;
}
export function browserProcess(): BrowserProcess {
  return runtimeLayer().process;
}
