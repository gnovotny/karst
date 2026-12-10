// The far side of `boundary-channel.test.ts`'s Worker case: one channel over `parentPort` that
// echoes a request, posts an event before each reply, answers `fail` with a coded error and
// never answers `hang`.
import { parentPort } from "node:worker_threads";
import { createBoundaryChannel } from "../../src/boundary-channel.js";
import { HistoryRequestError } from "../../src/project-history-diagnostics.js";

if (parentPort === null) throw new TypeError("boundary-channel-worker runs in a Worker");
const channel = createBoundaryChannel(parentPort, {
  onError(error) {
    throw error;
  },
  requests: {
    echo: {
      handle(member, value) {
        channel.event({ before: member });
        if (member === "fail") throw new HistoryRequestError("bound", "too many", "limit");
        if (member === "bytes") return (value as Uint8Array).byteLength;
        if (member === "response") return new Response("streamed", { status: 201 });
        return value;
      },
    },
    hang: { handle: () => new Promise(() => undefined) },
  },
});
