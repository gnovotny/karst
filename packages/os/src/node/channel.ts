import { createConnection, createServer, type Server, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import type {
  ChannelConnectOptions,
  ChannelListenOptions,
  ChannelServer,
  DuplexChannel,
} from "../index.js";

function listen(server: Server, address: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(address);
  });
}

/**
 * Unix-domain (and Linux abstract `\0` name) sockets. Socket-directory confinement — private
 * directory modes, `lstat` identity checks and exact removal — belongs to the callers that publish
 * a socket path; this module only binds and connects the address it is given.
 */
export const nodeDuplexChannel: DuplexChannel = Object.freeze({
  async listen(
    address: string,
    options: ChannelListenOptions,
    onConnection: (connection: Duplex) => void,
  ): Promise<ChannelServer> {
    const server = createServer({ allowHalfOpen: options.allowHalfOpen === true }, onConnection);
    await listen(server, address);
    return Object.freeze({
      close: () =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error === undefined ? resolve() : reject(error)));
        }),
    });
  },
  connect(address: string, options: ChannelConnectOptions = {}): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      let socket: Socket;
      try {
        socket = createConnection(address);
      } catch (error) {
        reject(error);
        return;
      }
      const onError = (error: Error): void => {
        socket.setTimeout(0);
        socket.off("timeout", onTimeout);
        socket.destroy();
        reject(error);
      };
      const onTimeout = (): void => {
        socket.off("error", onError);
        socket.off("connect", onConnect);
        socket.destroy();
        reject(
          Object.assign(new Error(`channel connect timed out: ${address}`), { code: "ETIMEDOUT" }),
        );
      };
      const onConnect = (): void => {
        socket.setTimeout(0);
        socket.off("timeout", onTimeout);
        socket.off("error", onError);
        resolve(socket);
      };
      if (options.timeoutMs !== undefined) {
        socket.setTimeout(options.timeoutMs);
        socket.once("timeout", onTimeout);
      }
      socket.once("error", onError);
      socket.once("connect", onConnect);
    });
  },
});
