import { sha256 } from "@karst/crypto";
import type { HttpEndpoints } from "@karst/os";
import { connect } from "node:net";
import { isAbsolute } from "node:path";
import {
  errnoCode,
  errorDetail,
  isProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { projectEndpointHostFailed, projectEndpointRefused } from "./diagnostics.js";

/** The browser default port; Karst Configuration does not store a port. */
export const PROJECT_BROWSER_DEFAULT_PORT = 3000;
export const PROJECT_LOOPBACK_HOST = "127.0.0.1" as const;
/** IANA dynamic/private-use range traversed by the deterministic generation plan. */
export const PROJECT_APPLICATION_PORT_MIN = 49_152;
export const PROJECT_APPLICATION_PORT_MAX = 65_535;
const PROJECT_APPLICATION_PORT_COUNT =
  PROJECT_APPLICATION_PORT_MAX - PROJECT_APPLICATION_PORT_MIN + 1;

export interface ProjectLoopbackEndpoint {
  readonly host: typeof PROJECT_LOOPBACK_HOST;
  readonly port: number;
}

export interface ProjectEndpointListener {
  readonly endpoint: ProjectLoopbackEndpoint;
  close(): Promise<void>;
}

export interface ProjectEndpointBinder {
  listen(endpoint: ProjectLoopbackEndpoint): Promise<ProjectEndpointListener>;
}

export interface OpenProjectEndpointsInput {
  readonly port?: number;
}

export interface RunningProjectEndpoints {
  readonly host: typeof PROJECT_LOOPBACK_HOST;
  readonly port: number;
  readonly browserUrl: string;
  close(): Promise<void>;
}

export interface ProjectApplicationEndpointPlanInput {
  /** Canonical absolute root returned by project-root validation. */
  readonly canonicalProjectRoot: string;
  /** Browser listener selected by the same invocation; omitted means the documented default. */
  readonly browserPort?: number;
}

export interface ProjectApplicationEndpointPlan {
  readonly host: typeof PROJECT_LOOPBACK_HOST;
  readonly portForGeneration: (generation: number) => number;
}

function loopback(port: number): ProjectLoopbackEndpoint {
  return Object.freeze({ host: PROJECT_LOOPBACK_HOST, port });
}

function sameEndpoint(left: ProjectLoopbackEndpoint, right: ProjectLoopbackEndpoint): boolean {
  return left.host === right.host && left.port === right.port;
}

function resolveProjectBrowserPort(port: number | undefined): number {
  const resolved = port === undefined ? PROJECT_BROWSER_DEFAULT_PORT : port;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > 65_535) {
    throw projectEndpointRefused(
      loopback(typeof resolved === "number" ? resolved : 0),
      "invalid-port",
      "expected an integer port in 1..65535; port 0 is refused because it would hunt an ephemeral endpoint",
    );
  }
  return resolved;
}

function validateGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new TypeError("project application generation must be a positive safe integer");
  }
}

/**
 * Pure application-process endpoint plan for one validated canonical root.
 * It never probes, scans, reads ambient configuration, or allocates machine-global state.
 */
export function createProjectApplicationEndpointPlan(
  input: ProjectApplicationEndpointPlanInput,
): ProjectApplicationEndpointPlan {
  if (!isAbsolute(input.canonicalProjectRoot)) {
    throw new TypeError("canonical project root must be an absolute path");
  }
  const browserPort = resolveProjectBrowserPort(input.browserPort);
  const digest = sha256(`karst.project-application-endpoint.v1\0${input.canonicalProjectRoot}`);
  const excludedBrowserPort =
    browserPort >= PROJECT_APPLICATION_PORT_MIN && browserPort <= PROJECT_APPLICATION_PORT_MAX
      ? browserPort
      : undefined;
  const availablePortCount =
    PROJECT_APPLICATION_PORT_COUNT - (excludedBrowserPort === undefined ? 0 : 1);
  const rootOffset =
    new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0) % availablePortCount;
  return Object.freeze({
    host: PROJECT_LOOPBACK_HOST,
    portForGeneration(generation: number): number {
      validateGeneration(generation);
      const generationOffset = (generation - 1) % availablePortCount;
      const availableIndex = (rootOffset + generationOffset) % availablePortCount;
      const unskippedPort = PROJECT_APPLICATION_PORT_MIN + availableIndex;
      return excludedBrowserPort !== undefined && unskippedPort >= excludedBrowserPort
        ? unskippedPort + 1
        : unskippedPort;
    },
  });
}

/** How long a loopback connect probe waits for an answer. */
const LOOPBACK_CONNECT_DEADLINE_MS = 500;

/** Whether a TCP connect to `127.0.0.1:port` reaches a listener. */
export type LoopbackPortAnswers = (port: number) => Promise<boolean>;

/**
 * A TCP connect to `127.0.0.1:port`: true when a listener accepts it (an exact `127.0.0.1`, a
 * `0.0.0.0` or a dual-stack `::` one), false when refused. No answer by the deadline counts as a
 * listener, since one whose backlog is full drops the connect.
 */
export const loopbackPortAnswers: LoopbackPortAnswers = (port) =>
  new Promise((resolve, reject) => {
    const socket = connect({ host: PROJECT_LOOPBACK_HOST, port });
    const settle = (finish: () => void): void => {
      clearTimeout(deadline);
      socket.destroy();
      finish();
    };
    // setImmediate: after a blocked event loop, a refusal already queued settles before the deadline.
    const deadline = setTimeout(
      () => setImmediate(() => settle(() => resolve(true))),
      LOOPBACK_CONNECT_DEADLINE_MS,
    );
    socket.once("connect", () => settle(() => resolve(true)));
    socket.once("error", (error) =>
      settle(() => (errnoCode(error) === "ECONNREFUSED" ? resolve(false) : reject(error))),
    );
  });

/**
 * On macOS, refuses `port` with `EADDRINUSE` when a loopback connect reaches a listener: a
 * `127.0.0.1` bind succeeds there beside a wildcard listener another process of the same user holds
 * on the port (`SO_REUSEADDR` conflicts only on the exact address), and would then take that
 * listener's loopback traffic. A probe, not a `0.0.0.0` bind: that is reachable from the network
 * and raises the macOS firewall prompt. On Linux a `127.0.0.1` bind already refuses a wildcard
 * listener, so nothing is probed.
 */
export async function refuseAnsweredLoopbackPort(
  port: number,
  platform: NodeJS.Platform = process.platform,
  answers: LoopbackPortAnswers = loopbackPortAnswers,
): Promise<void> {
  if (platform !== "darwin" || !(await answers(port))) return;
  throw Object.assign(
    new Error(`listen EADDRINUSE: another listener answers ${PROJECT_LOOPBACK_HOST}:${port}`),
    { code: "EADDRINUSE" },
  );
}

/**
 * The application endpoint is free now: bind it and release it at once (the child owns the real
 * bind), then, on macOS, check that no other listener answers it (`refuseAnsweredLoopbackPort`).
 * The probe follows the release, which would otherwise answer it.
 */
export async function requireAvailableLoopbackPort(
  endpoints: HttpEndpoints,
  port: number,
  platform: NodeJS.Platform = process.platform,
  answers: LoopbackPortAnswers = loopbackPortAnswers,
): Promise<void> {
  const probe = await endpoints.serve(
    { host: PROJECT_LOOPBACK_HOST, port },
    async () => Response.error(),
    { keepsProcessAlive: false },
  );
  await probe.close();
  await refuseAnsweredLoopbackPort(port, platform, answers);
}

function memoizedRetryingClose(close: () => Promise<void>): () => Promise<void> {
  let closePromise: Promise<void> | undefined;
  return () => {
    if (closePromise !== undefined) return closePromise;
    let attempt: Promise<void>;
    try {
      attempt = close();
    } catch (error) {
      attempt = Promise.reject(error);
    }
    closePromise = attempt.catch((error: unknown) => {
      closePromise = undefined;
      throw error;
    });
    return closePromise;
  };
}

function boundedErrorDetail(error: unknown): string {
  const detail = errorDetail(error).replace(/\s+/gu, " ").trim();
  return detail.length <= 240 ? detail : `${detail.slice(0, 237)}...`;
}

async function closeMismatchedListener(
  listener: ProjectEndpointListener,
  requested: ProjectLoopbackEndpoint,
): Promise<void> {
  try {
    await listener.close();
  } catch (error) {
    throw projectEndpointHostFailed(
      requested,
      "cleanup-failed",
      `listener endpoint disagreed with the requested exact endpoint; cleanup failed: ${boundedErrorDetail(error)}`,
      error,
    );
  }
}

/** Package-internal dependency seam; not re-exported from the root barrel. */
export async function openProjectEndpointsWithBinder(
  input: OpenProjectEndpointsInput,
  bind: ProjectEndpointBinder,
): Promise<RunningProjectEndpoints> {
  const port = resolveProjectBrowserPort(input.port);
  const endpoint = loopback(port);
  let listener: ProjectEndpointListener;
  try {
    listener = await bind.listen(endpoint);
  } catch (error) {
    if (isProjectDiagnosticError(error)) throw error;
    const code = errnoCode(error);
    if (code === "EADDRINUSE") {
      throw projectEndpointRefused(endpoint, "address-in-use", errorDetail(error), error);
    }
    throw projectEndpointHostFailed(endpoint, "bind-failed", errorDetail(error), error);
  }
  if (!sameEndpoint(listener.endpoint, endpoint)) {
    await closeMismatchedListener(listener, endpoint);
    throw projectEndpointHostFailed(
      endpoint,
      "bind-failed",
      "listener endpoint disagrees with the requested exact endpoint",
    );
  }
  const close = memoizedRetryingClose(async () => {
    try {
      await listener.close();
    } catch (error) {
      throw projectEndpointHostFailed(endpoint, "cleanup-failed", boundedErrorDetail(error), error);
    }
  });
  return Object.freeze({
    host: PROJECT_LOOPBACK_HOST,
    port,
    browserUrl: `http://${PROJECT_LOOPBACK_HOST}:${port}/`,
    close,
  });
}
