import { threadChildChannels } from "../../src/testing/index.js";
import { runCheckpointChild } from "./checkpoint-protocol.js";

const { args, channels } = threadChildChannels();
await runCheckpointChild(channels, args[0]!);
