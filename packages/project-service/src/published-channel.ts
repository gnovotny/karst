import type { Duplex } from "node:stream";

import type { DuplexChannel } from "@karst/os";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import {
  startPublishedUnixSocket,
  type PublishedUnixSocketIdentity,
  type PublishedUnixSocketInput,
  type RunningUnixSocket,
} from "./unix-socket.js";

type ProjectChannelPublicationIdentity =
  | Readonly<{ readonly kind: "unix-inode"; readonly value: PublishedUnixSocketIdentity }>
  | Readonly<{
      readonly kind: "browser-channel";
      readonly value: Readonly<{ readonly address: string }>;
    }>;

export interface RunningProjectChannel extends RunningUnixSocket {
  readonly publicationIdentity: ProjectChannelPublicationIdentity;
}

/**
 * Browser publication: the platform channel treats an absolute path as a published address.
 * The browser runtime uses a page registry. Accepted connections are destroyed on close, as the Unix publication does, so close
 * never waits on a peer that keeps its connection open.
 */
export async function startPublishedBrowserChannel(input: {
  readonly channel: DuplexChannel;
  readonly socketPath: string;
  readonly onConnection: (connection: Duplex) => void;
}): Promise<RunningProjectChannel> {
  const connections = new Set<Duplex>();
  const server = await input.channel.listen(
    input.socketPath,
    { allowHalfOpen: true },
    (connection) => {
      connections.add(connection);
      connection.once("close", () => connections.delete(connection));
      input.onConnection(connection);
    },
  );
  return Object.freeze({
    socketPath: input.socketPath,
    publicationIdentity: Object.freeze({
      kind: "browser-channel" as const,
      value: Object.freeze({ address: input.socketPath }),
    }),
    async close(): Promise<void> {
      for (const connection of connections) connection.destroy();
      await server.close();
    },
  });
}

/** The validated profile selects the transport once at service construction. */
export async function startPublishedProjectChannel(
  input: PublishedUnixSocketInput & { readonly browserProfile?: BrowserRuntimeProfile },
): Promise<RunningProjectChannel> {
  if (input.browserProfile === undefined) {
    const running = await startPublishedUnixSocket(input);
    return Object.freeze({
      ...running,
      publicationIdentity: Object.freeze({
        kind: "unix-inode" as const,
        value: running.publication!,
      }),
    });
  }
  return startPublishedBrowserChannel({
    channel: input.dependencies.channel,
    socketPath: input.socketPath,
    onConnection: input.onConnection,
  });
}
