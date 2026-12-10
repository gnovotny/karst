// Serves one streamed body: the first pull answers `size` bytes of "A". With "exit", the second
// pull answers `size` bytes of "B" and the process exits right after posting them; with "kill",
// the second pull never answers and the process waits to be killed.
"use strict";
const { createHttpEndpoints } = require("/t/seams.cjs");

const [port, mode, size] = process.argv.slice(3);
void createHttpEndpoints().serve({ port: Number(port) }, async () => {
  let pulls = 0;
  return new Response(
    new ReadableStream(
      {
        pull(controller) {
          pulls += 1;
          if (pulls === 1) {
            controller.enqueue(new Uint8Array(Number(size)).fill(65));
            return undefined;
          }
          if (mode === "exit" && pulls === 2) {
            controller.enqueue(new Uint8Array(Number(size)).fill(66));
            setTimeout(() => process.exit(0), 0);
            return undefined;
          }
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    ),
  );
});
