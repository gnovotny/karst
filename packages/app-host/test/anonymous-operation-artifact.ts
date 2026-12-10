import { nativeServerReferenceIdOf } from "@karst/atlas";

import type { VersionArtifact } from "../src/artifact.js";
import { linkedServerOperationArtifact } from "./fixtures/nf.js";

export const ANONYMOUS_OPERATION_PINS = Object.freeze({
  programId: "program:anonymous-context",
  activationId: "activation:anonymous-context",
});

/** Minimal selected-image artifact carrying the host-owned anonymous pins. */
export async function anonymousOperationArtifact(tenantId: string): Promise<VersionArtifact> {
  return linkedServerOperationArtifact({
    v: "anonymous-operation-artifact",
    tenantId,
    functionName: "echo",
    pins: ANONYMOUS_OPERATION_PINS,
  });
}

export function anonymousOperationReferenceId(artifact: VersionArtifact): string | undefined {
  const operation = artifact.serverOperations?.[0];
  return operation === undefined
    ? undefined
    : nativeServerReferenceIdOf({
        callableId: operation.callableId,
        callableVersion: operation.operationVersion,
        transport: "operation",
        ...ANONYMOUS_OPERATION_PINS,
      });
}
