// Node-launcher entry: channels are the inherited descriptors of the production layout.
import { createNodeChildChannels } from "@karst/os/node";
import { PROJECT_SERVICE_HOST_CHILD_CHANNELS } from "@karst/app-host/project-service-child-channels";

import { runHostChildProtocol } from "./host-child-protocol-fixture.js";

await runHostChildProtocol(
  createNodeChildChannels(PROJECT_SERVICE_HOST_CHILD_CHANNELS),
  process.argv[2]!,
  process.pid,
);
