import { sha256Hex } from "@karst/crypto";

export interface InvocationCorrelationOwner {
  readonly sessionId: string;
  readonly incarnation: number;
}

/** Who reads coverage: their session and their user, which a stored row must match. */
export interface InvocationCoverageReader extends InvocationCorrelationOwner {
  readonly userId: string | null;
}

export interface InvocationCorrelationRequestPins {
  readonly programId: string;
  readonly version: string;
  readonly imageId: string;
  readonly activationId: string;
  readonly serverReferenceId: string;
}

/** A token identifies one claim in the project journal, regardless of session changes. */
export function invocationCorrelationDigest(token: string): string | undefined {
  if (!/^[0-9a-f]{32}$/.test(token)) return undefined;
  return sha256Hex(`invocation-correlation-v1\0${token}`);
}

export function encodeInvocationCorrelationOwner(sessionId: string, incarnation: number): string {
  return JSON.stringify([1, sessionId, incarnation]);
}

export function decodeInvocationCorrelationOwner(
  encoded: string,
): InvocationCorrelationOwner | undefined {
  try {
    const value: unknown = JSON.parse(encoded);
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value[0] !== 1 ||
      typeof value[1] !== "string" ||
      value[1].length === 0 ||
      typeof value[2] !== "number" ||
      !Number.isSafeInteger(value[2]) ||
      value[2] < 0 ||
      JSON.stringify(value) !== encoded
    )
      return undefined;
    return { sessionId: value[1], incarnation: value[2] };
  } catch {
    return undefined;
  }
}

export function encodeInvocationCorrelationRequest(pins: InvocationCorrelationRequestPins): string {
  return JSON.stringify([
    1,
    pins.programId,
    pins.version,
    pins.imageId,
    pins.activationId,
    pins.serverReferenceId,
  ]);
}

export function decodeInvocationCorrelationRequest(
  encoded: string,
): InvocationCorrelationRequestPins | undefined {
  try {
    const value: unknown = JSON.parse(encoded);
    if (
      !Array.isArray(value) ||
      value.length !== 6 ||
      value[0] !== 1 ||
      value.slice(1).some((part) => typeof part !== "string" || part.length === 0) ||
      JSON.stringify(value) !== encoded
    )
      return undefined;
    return {
      programId: value[1],
      version: value[2],
      imageId: value[3],
      activationId: value[4],
      serverReferenceId: value[5],
    };
  } catch {
    return undefined;
  }
}
