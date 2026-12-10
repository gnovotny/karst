import type { NodeFsCapabilities } from "../shared/wire/fs";
export class SyncFsUnavailable extends Error {
  readonly capabilities: NodeFsCapabilities;
  constructor(capabilities: NodeFsCapabilities) {
    super(
      `node-worker: synchronous filesystem unavailable (${capabilities.reason})` +
        (capabilities.detail ? `: ${capabilities.detail}` : ""),
    );
    this.name = "SyncFsUnavailable";
    this.capabilities = capabilities;
  }
}
