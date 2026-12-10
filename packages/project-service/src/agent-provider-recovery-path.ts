import { sha256Hex } from "@karst/crypto";
import { dirname, join } from "node:path";

import { ProviderCommandError } from "./agent-provider-command-error.js";

export const PI_SOURCE_RECOVERY_RECORD_NAME = "source-mutation-recovery.json" as const;

export function piSourceRecoveryRecordPath(configDirectory: string): string {
  if (configDirectory.length === 0 || configDirectory.includes("\0")) {
    throw new ProviderCommandError("invalid-command-input", "recovery record directory is invalid");
  }
  return join(configDirectory, PI_SOURCE_RECOVERY_RECORD_NAME);
}

/** Stable private recovery owner for one trusted Pi session, beside the unkeyed path above. */
export function piSourceRecoverySessionRecordPath(
  legacyRecordPath: string,
  sessionKey: string,
): string {
  if (
    legacyRecordPath.length === 0 ||
    legacyRecordPath.includes("\0") ||
    typeof sessionKey !== "string" ||
    sessionKey.length === 0 ||
    sessionKey.includes("\0")
  ) {
    throw new ProviderCommandError("invalid-command-input", "Pi recovery owner is invalid");
  }
  const digest = sha256Hex(`karst/pi-source-recovery/session/v1\0${sessionKey}`);
  return join(dirname(legacyRecordPath), `source-mutation-recovery.${digest}.json`);
}
