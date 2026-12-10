/**
 * Host side of the program server control routes
 * (`program-server-host-protocol.ts`). Dispatch is only by the host-issued
 * activation, entry and query source ids the executor published; the routes add transport,
 * authentication and the refusal/authored classification, nothing else.
 */
import { encodeOperationResult } from "@karst/server-operation";
import {
  programDispatchRefused,
  programValueNotJson,
  operationTransportPathOf,
  ProgramServerRuntimeError,
} from "./program-server-diagnostics.js";
import { FailedAssertionError } from "./me-stage.js";

import type { HostRequest, HostResponse } from "./http-exchange.js";
import { isJsonBodyTooLargeError, readBodyBytes } from "./json-body.js";
import { readTrustedApplicationDatabaseError } from "./physical-database.js";
import { readTrustedApplicationWriteReject } from "./application-write-stage.js";
import { isProgramNativeQueryRefusal } from "./program-native-query.js";
import {
  PROGRAM_SERVER_HOST_PATHS_V1,
  programServerHostErrorOf,
  ownProgramServerHostInvokeV1,
  ownProgramServerHostRetireV1,
  type ProgramServerHostActivateResultV1,
  type ProgramServerHostInvokeResultV1,
  type ProgramServerHostInvokeV1,
  type ProgramServerHostRetireResultV1,
  type ProgramServerHostTransportReason,
  type ProgramServerHostUpdateResultV1,
} from "./program-server-host-protocol.js";
import {
  isModuleExecutorRefusal,
  type ProgramInvokeOptions,
  type ProgramServerActivation,
} from "./module-executor.js";

function errorAnswer(error: unknown) {
  if (error instanceof FailedAssertionError)
    return {
      ok: false as const,
      error: programServerHostErrorOf(
        { ...error.diagnostic, name: error.name, message: error.message },
        true,
      ),
    };
  return {
    ok: false as const,
    error: programServerHostErrorOf(
      error,
      isModuleExecutorRefusal(error) ||
        isProgramNativeQueryRefusal(error) ||
        readTrustedApplicationDatabaseError(error) !== undefined ||
        readTrustedApplicationWriteReject(error) !== undefined,
    ),
  };
}

/** `activate` and `update` answer the activation the executor published. */
async function activationAnswer(
  run: () => Promise<ProgramServerActivation>,
): Promise<ProgramServerHostActivateResultV1> {
  try {
    const activation = await run();
    return {
      ok: true,
      activation: {
        activationId: activation.activationId,
        programRevisionId: activation.programRevisionId,
        programInstanceId: activation.programInstanceId,
        sourceReleaseImageId: activation.sourceReleaseImageId,
        pinnedReleaseImageId: activation.pinnedReleaseImageId,
        binding: activation.binding,
        recordId: activation.recordId,
        entryIds: [...activation.entryIds],
        querySourceIds: [...activation.querySourceIds],
      },
    };
  } catch (error) {
    return errorAnswer(error);
  }
}

/** The executor surface the routes drive. */
interface ProgramServerHostExecutor {
  /** Body: a program server successor message (`nf-successor/6`). */
  activateProgram(successorBytes: Uint8Array): Promise<ProgramServerActivation>;
  updateProgram(successorBytes: Uint8Array): Promise<ProgramServerActivation>;
  invokeProgram(
    activationId: string,
    entryId: string,
    args: readonly unknown[],
    options: ProgramInvokeOptions,
  ): Promise<{ readonly value: unknown }>;
  retireProgram(activationId: string): Promise<void>;
}

export interface ProgramServerHostRouteContext {
  /** The request carried the host bearer token. */
  readonly authorized: boolean;
  readonly executor: ProgramServerHostExecutor;
  /** The host's request clock, recorded on the invocation frame. */
  readonly nowMs: () => number;
  readonly currentUser?: (
    request: ProgramServerHostInvokeV1,
    nowMs: () => number,
  ) => Promise<{ readonly id: string } | null>;
  /** The rules' caller for this call. The executor refuses a call with auth enabled and no value. */
  readonly accessOption?: (
    me: { readonly id: string } | null,
    userScopeProgram: boolean,
  ) => Pick<ProgramInvokeOptions, "access">;
  /** Genuine activation-bound application callable dispatch inside its readonly database snapshot. */
  readonly invokeNativeQuery?: (
    request: Readonly<{ activationId: string; querySourceId: string; args: readonly unknown[] }>,
    options: ProgramInvokeOptions,
  ) => Promise<{ readonly value: unknown }>;
}

function send(res: HostResponse, status: number, body: unknown): void {
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  res.respond(
    status,
    {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
    },
    bytes,
  );
}

function refuse(res: HostResponse, status: number, reason: ProgramServerHostTransportReason): void {
  send(res, status, { ok: false, reason });
}

class MalformedRequest extends Error {}

async function readJson(req: HostRequest): Promise<unknown> {
  const bytes = await readBodyBytes(req);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new MalformedRequest("request body is not JSON");
  }
}

export async function handleProgramServerHostRoute(
  req: HostRequest,
  res: HostResponse,
  context: ProgramServerHostRouteContext,
): Promise<void> {
  if (!context.authorized) {
    refuse(res, 401, "program-server-unauthorized");
    return;
  }
  const pathname = req.url.split("?", 1)[0] ?? "";
  const route = Object.entries(PROGRAM_SERVER_HOST_PATHS_V1).find(
    ([, path]) => path === pathname,
  )?.[0];
  if (route === undefined) {
    refuse(res, 404, "program-server-route-unknown");
    return;
  }
  if (req.method !== "POST") {
    refuse(res, 405, "program-server-method-not-allowed");
    return;
  }
  try {
    if (route === "activate") {
      const bytes = await readBodyBytes(req);
      send(res, 200, await activationAnswer(() => context.executor.activateProgram(bytes)));
      return;
    }
    if (route === "update") {
      const bytes = await readBodyBytes(req);
      const answer: ProgramServerHostUpdateResultV1 = await activationAnswer(() =>
        context.executor.updateProgram(bytes),
      );
      send(res, 200, answer);
      return;
    }
    if (route === "invoke") {
      const request = ownProgramServerHostInvokeV1(await readJson(req));
      if (request === undefined) throw new MalformedRequest("invoke request is malformed");
      let answer:
        | { readonly ok: true; readonly encodedResult: string }
        | Extract<ProgramServerHostInvokeResultV1, { readonly ok: false }>;
      try {
        const now = context.nowMs();
        const nowMs = () => now;
        const me = (await context.currentUser?.(request, nowMs)) ?? null;
        const options: ProgramInvokeOptions = {
          // Identity verification and execution share the request clock.
          nowMs,
          currentUser: me,
          ...context.accessOption?.(me, request.userScope === true),
          requestId: `program:${globalThis.crypto.randomUUID()}`,
        };
        let invoked: { readonly value: unknown };
        if (request.querySourceId !== undefined) {
          if (context.invokeNativeQuery === undefined) {
            throw new ProgramServerRuntimeError(
              programDispatchRefused("unknown-entry", request.activationId, {
                querySourceId: request.querySourceId,
              }),
              "Program readonly query source dispatch is unavailable",
            );
          }
          invoked = await context.invokeNativeQuery(request, options);
        } else {
          invoked = await context.executor.invokeProgram(
            request.activationId,
            request.entryId,
            request.args,
            options,
          );
        }
        const { value } = invoked;
        const encoded = encodeOperationResult(value);
        if (!encoded.ok)
          throw new ProgramServerRuntimeError(
            programValueNotJson(
              "result-not-json",
              request.activationId,
              request.querySourceId === undefined
                ? request.entryId
                : { querySourceId: request.querySourceId },
              operationTransportPathOf(encoded.failure.path),
            ),
            request.querySourceId === undefined
              ? "server-operation result codec refused worker result"
              : "Program query source result codec refused worker result",
          );
        answer = { ok: true, encodedResult: encoded.encoded };
      } catch (error) {
        answer = errorAnswer(error);
      }
      send(res, 200, answer);
      return;
    }
    const request = ownProgramServerHostRetireV1(await readJson(req));
    if (request === undefined) throw new MalformedRequest("retire request is malformed");
    let answer: ProgramServerHostRetireResultV1;
    try {
      await context.executor.retireProgram(request.activationId);
      answer = { ok: true };
    } catch (error) {
      answer = errorAnswer(error);
    }
    send(res, 200, answer);
  } catch (error) {
    if (isJsonBodyTooLargeError(error)) {
      refuse(res, 413, "program-server-request-too-large");
      return;
    }
    if (error instanceof MalformedRequest) {
      refuse(res, 400, "program-server-request-malformed");
      return;
    }
    throw error;
  }
}
