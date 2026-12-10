// Uploads a streamed request body: "some" on the first pull. With "exit", the process exits on the
// second pull; with "kill", the second pull never answers and the process waits to be killed.
"use strict";
const { createHttpEndpoints } = require("/t/seams.cjs");

const [port, mode] = process.argv.slice(3);
let pulls = 0;
const body = new ReadableStream(
  {
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(new TextEncoder().encode("some"));
        return undefined;
      }
      if (mode === "exit") setTimeout(() => process.exit(0), 0);
      return new Promise(() => {});
    },
  },
  { highWaterMark: 0 },
);
createHttpEndpoints()
  .fetch(`http://127.0.0.1:${port}/upload`, { method: "POST", body, duplex: "half" })
  .catch(() => {});
