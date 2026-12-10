import { createNodeChildChannels } from "../../src/node/index.js";
import { CHECKPOINT_LAYOUT, runCheckpointChild } from "./checkpoint-protocol.js";

await runCheckpointChild(createNodeChildChannels(CHECKPOINT_LAYOUT), process.argv[2]!);
