// Writes `count` chunks of `size` bytes (chunk k filled with k % 251) on a browser byte channel, then
// exits at once ("exit"), or reports on `control` that every chunk was written and waits to be
// killed ("kill").
"use strict";
const { createDuplexChannel } = require("/t/seams.cjs");

const [address, control, mode, count, size] = process.argv.slice(3);
const channel = createDuplexChannel();
void (async () => {
  const connection = await channel.connect(address);
  for (let index = 0; index < Number(count); index += 1)
    connection.write(Buffer.alloc(Number(size), index % 251));
  if (mode === "exit") process.exit(0);
  (await channel.connect(control)).write("written");
})();
