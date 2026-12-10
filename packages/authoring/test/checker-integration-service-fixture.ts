/**
 * Shared project-service drivers for the checker product proofs: an in-process service over the
 * checkout-built authority, MCP agent attachment and patches, served-head polling, and one Chrome
 * page with failure diagnostics.
 */
import { expect } from "vitest";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { verifyAttachedAgentGrant } from "../../cli/src/project/agent-system-prompt";
import {
  attachAgentControl,
  confirmProjectControl,
  detachAgentControl,
  inspectControlServer,
} from "../../cli/src/project/control-client";
import { isProjectDiagnosticError } from "../../authoring-surface/src/project-diagnostic";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  nodeProjectRootFileSystem,
  validateProjectRoot,
  type ValidatedProjectRoot,
} from "../../project-service/src/index";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
  type ProjectMcpSocketEnvelopeV1,
} from "../../project-service/src/mcp-framing";
import {
  appendInstalledDiagnosticRow,
  captureInstalledBrowserFailure,
  compilerReadinessPhaseTrace,
  installedDiagnosticUrl,
  preserveInstalledFailure,
  summarizeInstalledError,
} from "./installed-slow-diagnostics";
import { reserveLoopbackPort } from "../../project-service/src/local-process-lifecycle";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../../project-service/src/node-project-service";
import {
  KARST_CHECKOUT,
  chromium,
  type CheckoutCatalogAuthority,
  type ChromiumBrowser,
  type ChromiumPage,
} from "./checker-integration-fixture";
import { nodeDuplexChannel } from "../../os/src/node/index";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "../../authoring-surface/src/source-target-contract";
import { CORE_AUTHORING_TOOL_NAMES_V1 } from "../../authoring-surface/src/agent-protocol-core";

const CORE_TOOL_NAMES = new Set<string>(CORE_AUTHORING_TOOL_NAMES_V1);

/** Patch only on PGlite, over the empty starter's file pages. */
export const PATCH_ONLY_PGLITE_CONFIG = `${JSON.stringify({
  data: { database: { kind: "pglite" } },
  agent: { protocols: ["patch"] },
  authoring: { nativeFilesystem: true },
  routing: { directory: "src/routes", pages: "files" },
})}\n`;

export function launchChrome(): Promise<ChromiumBrowser> {
  return chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
}

export type Published = Readonly<{
  versionId: string;
  publicationRef: string;
  revisionDigest: string;
  stylesheetDigest: string;
  revisionBytes: Buffer;
  moduleBytes: Buffer;
  stylesheetBytes: Buffer;
}>;
type AcceptedHead = Readonly<{
  sessionId: string;
  walEpoch: string;
  seq: number;
  projectId: string;
}>;
/** The acquired candidate a served revision names, and the bytes served at its module URL. */
export type ServedEcosystem = Readonly<{
  candidate: Readonly<{ sortedRequestedSpecifiers: readonly string[] }>;
  servedBytes: Buffer;
}>;
type StoredPublication = Readonly<{ receipt: unknown; material: { files: readonly unknown[] } }>;
/** The standalone-distribution harness readers for the served and stored publication. */
export type PublicationHarness = {
  fetchPublishedProject(browserUrl: string): Promise<Published>;
  servedEcosystemModule(
    project: { readonly projectPath: string },
    browserUrl: string,
    published: Published,
  ): Promise<ServedEcosystem>;
  /** Takes the project lease: only while the service is stopped. */
  readInstalledPublications(
    projectPath: string,
    accepted: readonly { readonly head: AcceptedHead; readonly publicationRef: string }[],
  ): Promise<readonly StoredPublication[]>;
  assertEcosystemPublicationBytes(
    input: ServedEcosystem & {
      receipt: unknown;
      files: readonly unknown[];
      expectedSpecifiers: readonly string[];
    },
  ): unknown;
};

export async function publicationHarness(): Promise<PublicationHarness> {
  return (await import(
    pathToFileURL(join(KARST_CHECKOUT, "tools/standalone-distribution/harness.mjs")).href
  )) as PublicationHarness;
}

/** Starts the in-process project service on the checkout authority and waits for its opening. */
export async function startCheckoutProjectService(
  projectPath: string,
  authority: CheckoutCatalogAuthority,
): Promise<RunningNodeProjectService> {
  const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
  const service = await startNodeProjectService(
    found,
    { browserPort: await reserveLoopbackPort() },
    {
      projectDependencies: authority.dependencies,
      installedAuthorityRoot: authority.authorityRoot,
      installedRuntimePackageRoot: authority.runtime.packageRoot,
      serverHostChildEntryPath: join(
        authority.runtime.packageRoot,
        "dist/project-service-host-child.js",
      ),
      pgliteWorkerEntryPath: join(authority.runtime.packageRoot, "dist/pglite-worker.js"),
    },
  );
  const deadline = Date.now() + 180_000;
  let last = "service status unavailable";
  try {
    while (Date.now() < deadline) {
      const status = await service.status();
      last = JSON.stringify({
        session: status.session.kind,
        application: status.application,
        promotion: status.promotion,
        diagnostics: status.diagnostics,
      });
      if (
        status.session.kind === "accepted" &&
        status.application.kind === "active" &&
        status.promotion.kind === "served" &&
        status.promotion.availability === "active"
      )
        return service;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  } catch (error) {
    await service.close().catch(() => undefined);
    throw error;
  }
  await service.close().catch(() => undefined);
  throw new Error(`checkout project service did not serve its opening: ${last}`);
}

/** The service's readiness inspection, attached to browser failures. */
export function projectPhaseLog(projectPath: string): () => Promise<string> {
  return async () => {
    try {
      const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
      const inspection = await inspectControlServer(found, nodeDuplexChannel);
      if (inspection.service !== "running") return `readiness: service=${inspection.service}`;
      const status = inspection.status;
      return [
        `readiness: binding-phase=${status.bindingPhase} source=${status.sourceSynchronization.kind} ` +
          `application=${status.application.kind} promotion=${status.promotion.kind}`,
        ...status.diagnostics.map(
          (diagnostic) => `readiness diagnostic: ${diagnostic.code} ${diagnostic.message}`,
        ),
      ].join("\n");
    } catch (error) {
      return `readiness inspection-error: ${summarizeInstalledError(error).message}`;
    }
  };
}

/**
 * Opens one page on `browserUrl`, runs `run`, and on failure attaches page, console, request, and
 * readiness evidence. A caller-owned `browser` is reused and only the page is closed.
 */
export async function withProjectBrowser<T>(input: {
  readonly browser?: ChromiumBrowser;
  readonly browserUrl: string;
  readonly phaseLog: () => string | Promise<string>;
  readonly expectedSelectors?: readonly string[];
  readonly assertNoPageErrors?: boolean;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly run: (page: ChromiumPage) => Promise<T>;
}): Promise<T> {
  let browser: ChromiumBrowser | undefined = input.browser;
  let page: ChromiumPage | undefined;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  let original: unknown;
  let result: T | undefined;
  try {
    browser ??= await launchChrome();
    page = await browser.newPage({ viewport: input.viewport ?? { width: 800, height: 600 } });
    page.on("pageerror", (error) => appendInstalledDiagnosticRow(pageErrors, error.message));
    page.on("console", (message) => {
      if (message.type() === "error") appendInstalledDiagnosticRow(consoleErrors, message.text());
    });
    page.on("requestfailed", (request) => {
      appendInstalledDiagnosticRow(
        failedRequests,
        `${installedDiagnosticUrl(request.url())}: ${request.failure()?.errorText ?? "unknown failure"}`,
      );
    });
    await page.goto(input.browserUrl);
    result = await input.run(page);
    if (input.assertNoPageErrors === true) expect(pageErrors).toEqual([]);
  } catch (error) {
    original = error;
  }
  const browserEvidence =
    original === undefined || page === undefined
      ? undefined
      : await captureInstalledBrowserFailure({
          page,
          pageErrors,
          consoleErrors,
          failedRequests,
          expectedSelectors: input.expectedSelectors,
        });
  let closeError: unknown;
  try {
    if (input.browser === undefined) await browser?.close();
    else await page?.close();
  } catch (error) {
    closeError = error;
  }
  const diagnostics =
    original === undefined && closeError === undefined
      ? undefined
      : {
          restoration: undefined,
          cleanup: closeError === undefined ? undefined : summarizeInstalledError(closeError),
          compilerReadinessPhaseTrace: compilerReadinessPhaseTrace(await input.phaseLog()),
          browser: browserEvidence,
        };
  if (original !== undefined) throw preserveInstalledFailure(original, diagnostics!);
  if (closeError !== undefined) throw preserveInstalledFailure(closeError, diagnostics!);
  return result as T;
}

export function replaceFilePatch(path: string, before: string, after: string): string {
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ...before
      .trimEnd()
      .split("\n")
      .map((line) => `-${line}`),
    ...after
      .trimEnd()
      .split("\n")
      .map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
}

export function replaceAndDeletePatch(
  path: string,
  before: string,
  after: string,
  deletedPath: string,
): string {
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ...before
      .trimEnd()
      .split("\n")
      .map((line) => `-${line}`),
    ...after
      .trimEnd()
      .split("\n")
      .map((line) => `+${line}`),
    `*** Delete File: ${deletedPath}`,
    "*** End Patch",
  ].join("\n");
}

export function replaceAndAddPatch(
  path: string,
  before: string,
  after: string,
  addedPath: string,
  added: string,
): string {
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ...before
      .trimEnd()
      .split("\n")
      .map((line) => `-${line}`),
    ...after
      .trimEnd()
      .split("\n")
      .map((line) => `+${line}`),
    `*** Add File: ${addedPath}`,
    ...added
      .trimEnd()
      .split("\n")
      .map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
}

async function readAgentHandshake(socket: Socket) {
  return new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const newline = combined.indexOf(0x0a);
      if (newline < 0) return;
      socket.off("data", onData);
      try {
        resolve(decodeProjectAgentHandshakeReply(combined.subarray(0, newline + 1)));
      } catch (error) {
        reject(error);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

interface ProductMcpClient {
  call(
    id: number,
    name: string,
    args: Readonly<Record<string, unknown>>,
    invocationId?: number,
  ): Promise<Record<string, unknown>>;
  listTools(): Promise<readonly string[]>;
  close(): void;
}

export async function assertAcceptedPatchBecomesServed(
  found: ValidatedProjectRoot,
  result: Record<string, unknown>,
  label: string,
): Promise<void> {
  if (result.status !== "saved") {
    throw new Error(`${label} did not accept: ${JSON.stringify(result)}`);
  }
  expect(result).toMatchObject({
    revision: 1,
    target: { kind: "project" },
    draft: { dirty: false, invalidated: false },
    savedBasis: {
      kind: "project",
      snapshot: {
        head: {
          projectId: expect.any(String),
          seq: expect.any(Number),
          sessionId: expect.any(String),
          walEpoch: expect.any(String),
        },
      },
    },
  });
  const basis = ownSourceTargetBasisV1(result.savedBasis, { kind: "project" });
  expect(result.basis).toEqual(basis);
  if (basis.kind !== "project") throw new Error("project patch returned a foreign target basis");
  const expected = basis.snapshot.head;
  const matches = (head: {
    readonly projectId: string;
    readonly seq: number;
    readonly sessionId: string;
    readonly walEpoch: string;
  }): boolean =>
    head.projectId === expected.projectId &&
    head.seq === expected.seq &&
    head.sessionId === expected.sessionId &&
    head.walEpoch === expected.walEpoch;
  const deadline = Date.now() + 180_000;
  let last = "service status unavailable";
  while (Date.now() < deadline) {
    try {
      const inspection = await inspectControlServer(found, nodeDuplexChannel);
      if (inspection.service === "running") {
        const status = inspection.status;
        last = JSON.stringify(status);
        if (
          status.session.kind === "accepted" &&
          matches(status.session.head) &&
          status.sourceSynchronization.kind === "synchronized" &&
          matches(status.sourceSynchronization.acceptedHead) &&
          status.application.kind === "active" &&
          matches(status.application.acceptedHead) &&
          status.promotion.kind === "served" &&
          status.promotion.availability === "active" &&
          matches(status.promotion.acceptedHead) &&
          status.application.versionId === status.promotion.versionId &&
          status.application.publicationRef === status.promotion.publicationRef
        )
          return;
      }
    } catch (error) {
      const preparationStillOwnsControl =
        isProjectDiagnosticError(error) &&
        error.code === "KST_CONTROL_CONNECTION_FAILED" &&
        error.message.includes("timed out waiting for reply");
      if (!preparationStillOwnsControl) throw error;
      last = error.message;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} did not become served: ${last}`);
}

type ProductJsonRpcMessage = ProjectMcpSocketEnvelopeV1["message"];

async function connectProductMcp(
  socketPath: string,
  credential: string,
  initialBasis: SourceTargetBasisV1,
): Promise<ProductMcpClient> {
  const target = Object.freeze({ kind: "project" as const });
  let basis = ownSourceTargetBasisV1(initialBasis, target);
  const socket = createConnection(socketPath);
  socket.setNoDelay(true);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.write(encodeProjectAgentHandshake(credential));
  const handshake = await readAgentHandshake(socket);
  if (!handshake.ok) throw new Error(`agent handshake refused: ${JSON.stringify(handshake)}`);

  const decoder = new ProjectMcpFrameDecoder();
  const queued: ProjectMcpSocketEnvelopeV1[] = [];
  const waiters = new Map<string | number, (frame: ProjectMcpSocketEnvelopeV1) => void>();
  socket.on("data", (chunk) => {
    for (const frame of decoder.push(chunk)) {
      const id = "id" in frame.message ? frame.message.id : undefined;
      const accept = id === undefined ? undefined : waiters.get(id);
      if (accept === undefined) queued.push(frame);
      else {
        waiters.delete(id!);
        accept(frame);
      }
    }
  });
  const receive = async (id: string | number): Promise<ProjectMcpSocketEnvelopeV1> => {
    const index = queued.findIndex((frame) => "id" in frame.message && frame.message.id === id);
    if (index >= 0) return queued.splice(index, 1)[0]!;
    return new Promise((resolve) => waiters.set(id, resolve));
  };
  const request = async (
    id: string | number,
    message: ProductJsonRpcMessage,
  ): Promise<ProductJsonRpcMessage> => {
    const pending = receive(id);
    socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
    return (await pending).message;
  };
  await request(1, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "stage4c-product-proof", version: "1" },
    },
  });
  socket.write(
    encodeProjectMcpSocketFrame({
      revision: 1,
      kind: "jsonrpc",
      message: { jsonrpc: "2.0", method: "notifications/initialized" },
    }),
  );

  const resultPayload = (message: ProductJsonRpcMessage): Record<string, unknown> => {
    if ("error" in message && message.error !== undefined) {
      throw new Error(`MCP error: ${JSON.stringify(message.error)}`);
    }
    if (!("result" in message))
      throw new Error(`MCP response has no result: ${JSON.stringify(message)}`);
    const result = message.result as {
      readonly isError?: boolean;
      readonly structuredContent?: Record<string, unknown>;
      readonly content?: readonly { readonly text?: string }[];
    };
    const content = result.content?.[0]?.text;
    if (typeof content !== "string") throw new Error("MCP tool response has no text content");
    if (result.isError === true) throw new Error(`MCP tool call failed: ${content}`);
    // The whole result, bases included; the model's text omits them.
    if (result.structuredContent !== undefined) return result.structuredContent;
    try {
      return JSON.parse(content) as Record<string, unknown>;
    } catch (cause) {
      throw new Error(`MCP tool response is not JSON: ${content}`, { cause });
    }
  };
  return Object.freeze({
    async call(
      id: number,
      name: string,
      args: Readonly<Record<string, unknown>>,
      invocationId = id,
    ) {
      const response = resultPayload(
        await request(id, {
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: {
            name,
            arguments: {
              ...(CORE_TOOL_NAMES.has(name) ? {} : { target }),
              ...(["apply_patch", "discard_draft"].includes(name) ? { basis } : {}),
              ...args,
            },
            _meta: {
              "io.karst/invocation": {
                revision: 1,
                id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
              },
              "io.karst/attachment": {
                revision: 1,
                client: "other",
                key: "checker-service-authoring",
              },
            },
          },
        }),
      );
      const observed =
        name === "recover_write" && response.outcome === "recovered"
          ? (response.result as Record<string, unknown>)
          : response;
      if (observed.basis !== undefined) basis = ownSourceTargetBasisV1(observed.basis, target);
      return response;
    },
    async listTools() {
      const id = "stage4c-product-tools";
      const message = await request(id, { jsonrpc: "2.0", id, method: "tools/list", params: {} });
      if ("error" in message && message.error !== undefined) {
        throw new Error(`MCP error: ${JSON.stringify(message.error)}`);
      }
      if (!("result" in message)) throw new Error("MCP tools/list response has no result");
      const tools = (message.result as { readonly tools?: readonly { readonly name?: unknown }[] })
        .tools;
      if (!Array.isArray(tools) || tools.some((tool) => typeof tool.name !== "string")) {
        throw new Error("MCP tools/list response is malformed");
      }
      return Object.freeze(tools.map((tool) => tool.name as string));
    },
    close() {
      socket.destroy();
    },
  });
}

export interface ProductAgent {
  attach(): Promise<ReturnType<typeof verifyAttachedAgentGrant>>;
  detach(): Promise<void>;
  mcp(): ProductMcpClient;
  /** Calls `apply_patch` and confirms the agent mutation when the service asks for it. */
  applyPatch(id: number, patch: string): Promise<Record<string, unknown>>;
}

export function productAgent(found: ValidatedProjectRoot, label: string): ProductAgent {
  let client: ProductMcpClient | undefined;
  let grant: ReturnType<typeof verifyAttachedAgentGrant> | undefined;
  const mcp = (): ProductMcpClient => {
    if (client === undefined) throw new Error(`${label} MCP client is not attached`);
    return client;
  };
  return Object.freeze({
    async attach() {
      const attached = await attachAgentControl(found, nodeDuplexChannel);
      grant = verifyAttachedAgentGrant(attached.attachment);
      client = await connectProductMcp(
        join(found.socketsDirectory, "agent.sock"),
        grant.credential,
        { kind: "project", snapshot: grant.snapshot },
      );
      return grant;
    },
    async detach() {
      const closing = client;
      const attachment = grant;
      client = undefined;
      grant = undefined;
      try {
        if (attachment !== undefined)
          await detachAgentControl(found, nodeDuplexChannel, attachment);
      } finally {
        closing?.close();
      }
    },
    mcp,
    async applyPatch(id: number, patch: string) {
      let result = await mcp().call(id, "apply_patch", { patch });
      if (result.status === "confirmation-required") {
        const confirmation = result.confirmation as { operationId: string };
        const confirmed = await confirmProjectControl(
          found,
          nodeDuplexChannel,
          confirmation.operationId,
        );
        expect(confirmed.outcome).toBe("accepted");
        const recovered = await mcp().call(id + 100_000, "recover_write", {}, id);
        expect(recovered.outcome).toBe("recovered");
        result = recovered.result as Record<string, unknown>;
      }
      return result;
    },
  });
}
