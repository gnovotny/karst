// Writes the hosted WISP relay's configuration from the relay's host list (`epoxy-server-config.ts`).
// pnpm --filter @karst/browser-runtime gen:epoxy-server-config
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { EPOXY_SERVER_CONFIG_PATH, epoxyServerConfig } from "../src/epoxy-server-config.js";

const path = fileURLToPath(new URL(`../../../../${EPOXY_SERVER_CONFIG_PATH}`, import.meta.url));
await writeFile(path, epoxyServerConfig());
console.log(`wrote ${EPOXY_SERVER_CONFIG_PATH}`);
