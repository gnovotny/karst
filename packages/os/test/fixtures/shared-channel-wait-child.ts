import { once } from "node:events";
import { parentPort, workerData } from "node:worker_threads";

import {
  SharedByteChannel,
  sharedChannelReadable,
  sharedChannelWritable,
  type SharedByteChannelState,
} from "../../src/testing/shared-channel.js";

const { operation, state } = workerData as {
  readonly operation: "read" | "write";
  readonly state: SharedByteChannelState;
};
const channel = new SharedByteChannel(state);
if (operation === "read") {
  const stream = sharedChannelReadable(channel);
  let text = "";
  stream.on("data", (chunk) => { text += String(chunk); });
  const closed = once(stream, "close");
  parentPort!.once("message", () => stream.destroy());
  parentPort!.unref();
  parentPort!.postMessage("waiting");
  await closed;
  parentPort!.postMessage(text);
} else {
  const stream = sharedChannelWritable(channel);
  // The write callback below reports peer-close errors to the parent.
  stream.on("error", () => {});
  const written = new Promise<string>((resolve) => {
    stream.write("abcdefgh", (error) => resolve(error?.message ?? ""));
  });
  parentPort!.once("message", () => stream.destroy());
  parentPort!.unref();
  parentPort!.postMessage("waiting");
  const result = await written;
  stream.end();
  parentPort!.postMessage(result);
}
