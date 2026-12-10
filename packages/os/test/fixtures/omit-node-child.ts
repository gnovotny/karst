import type { LaunchChannelLayout } from "../../src/index.js";
import { createNodeChildChannels } from "../../src/node/index.js";

export const OMIT_LAYOUT: LaunchChannelLayout = Object.freeze([
  { name: "reserved", direction: "to-child" },
  { name: "credential", direction: "to-child" },
  { name: "echo", direction: "from-child" },
]);

// The credential arrives only if the omitted channel kept its slot (descriptor 3 reserved,
// credential on 4); a compacted layout would put it on 3 and this read would fail.
if (process.argv[2] === "child") {
  const channels = createNodeChildChannels(OMIT_LAYOUT);
  const credential = Buffer.from(channels.readAllSync("credential")).toString("utf8");
  channels.writeSync("echo", `${JSON.stringify({ credential })}\n`);
  // The parent's reader ends at this close while this child is still running.
  channels.close("echo");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
}
