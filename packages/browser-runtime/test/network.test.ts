// The browser runtime's Node networking exists exactly when the page configured a guest
// network relay, which the browser runtime supervisor names in the service process's environment.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { GUEST_NETWORK_ENV, hostNetworkFacts, PHOTO_SEARCH_ENV } from "../src/runtime/network.js";

describe("browser host network facts", () => {
  it("reports Node egress only with the relay the supervisor names", async () => {
    expect(hostNetworkFacts({ [GUEST_NETWORK_ENV]: "relay" }).nodeEgress).toBe(true);
    expect(hostNetworkFacts({}).nodeEgress).toBe(false);
    expect(hostNetworkFacts({ [GUEST_NETWORK_ENV]: "wisp" }).nodeEgress).toBe(false);
    const supervisor = await readFile(new URL("../web/supervisor.js", import.meta.url), "utf8");
    expect(supervisor).toContain(`const GUEST_NETWORK_ENV = "${GUEST_NETWORK_ENV}";`);
    expect(supervisor).toContain(`[GUEST_NETWORK_ENV]: "relay"`);
    expect(supervisor).toContain(`const PHOTO_SEARCH_ENV = "${PHOTO_SEARCH_ENV}";`);
  });
});
