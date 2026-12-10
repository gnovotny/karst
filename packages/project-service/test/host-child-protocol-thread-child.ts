// Thread-launcher entry: every channel is shared memory; the checkpoint blocks in Atomics.wait.
import { threadId } from "node:worker_threads";
import { threadChildChannels } from "@karst/os/testing";

import { runHostChildProtocol } from "./host-child-protocol-fixture.js";

const { args, channels } = threadChildChannels();
await runHostChildProtocol(channels, args[0]!, threadId);
