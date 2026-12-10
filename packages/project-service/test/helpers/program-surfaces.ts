/**
 * Shared harness of the program browser journeys
 * (`program-surfaces-*.test.ts`): a real project runtime whose
 * installed `karst` package carries the real Helm and the real
 * `karst/programs` module, the pinned Pi with its Karst MCP extension driven by a
 * conversational scripted Responses provider, and headless Chrome driven through Playwright.
 *
 * The test catalog authority installs stand-ins for `karst/helm` (no panel) and no
 * `karst/programs` or `karst/chat`. This replaces them as release assembly builds them
 * (`installTestHelmExport`, `installTestPrograms`): Helm's panel imports `karst/chat` and
 * `karst/catalog`, so the page holds one chat and one catalog.
 */
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { expect } from "vitest";

import { nodePiWorkerSpawn } from "../../src/pi-worker-host.js";
import { reserveLoopbackPort } from "../../src/local-process-lifecycle.js";
import { nodeProjectRootFileSystem } from "../../src/node-adapters.js";
import { validateProjectRoot } from "../../src/project-root.js";
import {
  SCRIPTED_PI_RESPONSES_MODEL,
  SCRIPTED_PI_RESPONSES_MODEL_REF,
  createScriptedPiResponsesProvider,
} from "../../../cli/test/helpers/scripted-pi-responses-provider.js";
import {
  installTestDependencies,
  installTestHelmExport,
  installTestPrograms,
  installTestReleasePackages,
  installTestBuiltCatalog,
} from "../project-dependencies-fixture.js";
import {
  classifierTestStores,
  startRuntime,
  type Lane,
  type Overrides,
} from "./program-lifecycle.js";
import { sourceTreeHelmLaunch } from "./source-helm-launch.js";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

// ---- the installed `karst` exports ----

/** The release's Helm (with its chat and catalog) and `karst/programs`. */
async function installSurfaceExports(root: string): Promise<void> {
  await installTestHelmExport(root);
  await installTestPrograms(root);
}

/** Every project directory `surfacesFixture` made and no cleanup has removed yet. */
const fixtureRoots = new Set<string>();

/**
 * Makes a project's mutation-lease directories writable again. A held lease keeps
 * `.karst/claims` and its token directories at 0500, so a case whose service close hung leaves
 * them locked and a plain `rm` refuses EACCES.
 */
async function unlockClaims(root: string): Promise<void> {
  const claims = join(root, ".karst", "claims");
  const entries = await readdir(claims, { withFileTypes: true }).catch(() => undefined);
  if (entries === undefined) return;
  await chmod(claims, 0o700);
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => chmod(join(claims, entry.name), 0o700)),
  );
}

/**
 * For `afterEach`, after `cleanupLifecycle`: removes every project directory still present,
 * including one an earlier case left when its close hung past its hook's timeout.
 */
export async function cleanupSurfaces(): Promise<void> {
  const roots = [...fixtureRoots];
  const results = await Promise.allSettled(
    roots.map(async (root) => {
      await unlockClaims(root);
      await rm(root, { recursive: true, force: true });
      fixtureRoots.delete(root);
    }),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}

/** `lifecycleFixture` with the real panel, `karst/programs` and `karst/chat` installed. */
export async function surfacesFixture(
  sources: Readonly<Record<string, string>>,
  configuration: Readonly<Record<string, unknown>> = {},
  options: { readonly builtCatalog?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "karst-program-u4-"));
  fixtureRoots.add(root);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: process.env.KARST_TEST_DATABASE_KIND ?? "sqlite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
      ...configuration,
    }),
  );
  for (const [path, source] of Object.entries(sources)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  await installTestReleasePackages(root);
  if (options.builtCatalog === true) await installTestBuiltCatalog(root);
  await installSurfaceExports(root);
  const installed = await installTestDependencies(root);
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  // Every Pi conversation (the panel's and the program conversations) uses the scripted model.
  await mkdir(join(project.karstDirectory, "state"), { recursive: true });
  await writeFile(
    join(project.karstDirectory, "state", "agent-provider.json"),
    `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
    { mode: 0o600 },
  );
  return { project, installed, browserPort: await reserveLoopbackPort() };
}

export type SurfacesFixture = Awaited<ReturnType<typeof surfacesFixture>>;

// ---- the scripted conversational Responses provider ----

export interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

export function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export type ScriptStep =
  | {
      readonly kind: "call";
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
      /** Checks the Karst tool result the next request carries back. */
      readonly expectResult: (result: Readonly<Record<string, unknown>>) => void;
      /** Hold the call until `hold` resolves; `held` resolves once the request arrived. */
      readonly hold?: Deferred;
      readonly held?: Deferred;
    }
  | {
      readonly kind: "text";
      readonly chunks: readonly string[];
      /** As a call's `hold` and `held`. */
      readonly hold?: Deferred;
      readonly held?: Deferred;
    };

/** The script whose `prompt` the request's last user message contains answers it. */
export interface PromptScript {
  readonly prompt: string;
  readonly steps: readonly ScriptStep[];
}

export interface ConversationProvider {
  readonly baseUrl: string;
  /** `prompt` names the script; `text` is the request's last user message. */
  readonly requests: readonly {
    readonly prompt: string;
    readonly step: number;
    readonly text: string;
  }[];
  readonly failure: Error | undefined;
  /** Adds scripts; a later prompt may name one added after the service started. */
  add(...scripts: readonly PromptScript[]): void;
  /** Drops every script, so a later one with the same prompt answers, and the failure seen so far. */
  clear(): void;
  close(): Promise<void>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function partsText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      const text = asRecord(part)?.text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function sse(response: ServerResponse, event: Record<string, unknown>): void {
  if (!response.destroyed && !response.writableEnded)
    response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function completed(
  id: string,
  output: readonly Record<string, unknown>[],
): Record<string, unknown> {
  return {
    id,
    object: "response",
    created_at: 0,
    status: "completed",
    output,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}

/**
 * Answers every prompt of every Pi conversation: the request's last user message selects a
 * script, the function-call outputs after it select the step (adapted from the Helm product journey's provider).
 */
export async function startConversationProvider(
  initial: readonly PromptScript[] = [],
): Promise<ConversationProvider> {
  const scripts = [...initial];
  const requests: { prompt: string; step: number; text: string }[] = [];
  let failure: Error | undefined;
  let counter = 0;
  // The handler catches its own failures and records them in `failure`.
  const server = createServer((request, response) => {
    void (async () => {
      counter += 1;
      const number = counter;
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const payload = asRecord(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        if (payload?.stream !== true || payload.model !== SCRIPTED_PI_RESPONSES_MODEL) {
          throw new Error(
            `unexpected Responses request ${JSON.stringify({ stream: payload?.stream, model: payload?.model })}`,
          );
        }
        const items = (Array.isArray(payload.input) ? payload.input : []).map(
          (item) => asRecord(item) ?? {},
        );
        const lastUser = items.map((item) => item.role).lastIndexOf("user");
        if (lastUser === -1) throw new Error("Responses request has no user message");
        const prompt = partsText(items[lastUser]!.content);
        // The run context can contain other prompt literals from the application source. The
        // actual request precedes that context, so select its earliest matching script.
        const script = scripts
          .map((candidate) => ({ candidate, at: prompt.indexOf(candidate.prompt) }))
          .filter((match) => match.at >= 0)
          .sort((a, b) => a.at - b.at)[0]?.candidate;
        if (script === undefined)
          throw new Error(`no script for prompt ${JSON.stringify(prompt.slice(0, 400))}`);
        const outputs = items
          .slice(lastUser)
          .filter((item) => item.type === "function_call_output");
        const step = outputs.length;
        requests.push({ prompt: script.prompt, step, text: prompt });
        if (step > 0) {
          const previous = script.steps[step - 1];
          if (previous?.kind !== "call")
            throw new Error(`step ${String(step - 1)} of ${script.prompt} is not a call`);
          // Pi joins the MCP text blocks with newlines: the result as one JSON line, then the read
          // rows and module patches it leaves out.
          const text = partsText(outputs.at(-1)!.output);
          const end = text.indexOf("\n");
          previous.expectResult(
            JSON.parse(end === -1 ? text : text.slice(0, end)) as Record<string, unknown>,
          );
        }
        const current = script.steps[step];
        if (current === undefined) throw new Error(`no step ${String(step)} for ${script.prompt}`);
        if (current.hold !== undefined) {
          current.held?.resolve();
          await current.hold.promise;
        }
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const id = `resp_${String(number)}`;
        sse(response, { type: "response.created", response: { id } });
        if (current.kind === "call") {
          const item = {
            type: "function_call",
            id: `fc_${String(number)}`,
            call_id: `call_${String(number)}`,
            name: current.name,
            arguments: JSON.stringify(current.arguments),
            status: "completed",
          };
          sse(response, {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, arguments: "" },
          });
          sse(response, {
            type: "response.function_call_arguments.delta",
            output_index: 0,
            item_id: item.id,
            delta: item.arguments,
          });
          sse(response, {
            type: "response.function_call_arguments.done",
            output_index: 0,
            item_id: item.id,
            arguments: item.arguments,
          });
          sse(response, { type: "response.output_item.done", output_index: 0, item });
          sse(response, { type: "response.completed", response: completed(id, [item]) });
        } else {
          const text = current.chunks.join("");
          const item = {
            id: `msg_${String(number)}`,
            type: "message",
            role: "assistant",
            status: "completed",
            phase: "final_answer",
            content: [{ type: "output_text", text, annotations: [], logprobs: [] }],
          };
          sse(response, {
            type: "response.output_item.added",
            output_index: 0,
            item: { ...item, content: [] },
          });
          for (const delta of current.chunks) {
            sse(response, {
              type: "response.output_text.delta",
              output_index: 0,
              content_index: 0,
              delta,
            });
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          sse(response, { type: "response.output_item.done", output_index: 0, item });
          sse(response, { type: "response.completed", response: completed(id, [item]) });
        }
        response.end("data: [DONE]\n\n");
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
        if (!response.headersSent) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ error: { message: failure.message, type: "invalid_request_error" } }),
          );
        } else {
          response.end();
        }
      }
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("provider did not bind TCP");
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
    get requests() {
      return requests;
    },
    get failure() {
      return failure;
    },
    add: (...added) => {
      scripts.push(...added);
    },
    clear: () => {
      scripts.length = 0;
      failure = undefined;
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close").catch(() => undefined);
    },
  };
}

/**
 * Start the runtime with the pinned Pi on `provider`; returns the lane and a cleanup. With
 * `classifierClient` (a `scriptedClassifier`), the classifier answers through it on the project route `classifier-only` with a saved
 * key (`classifierTestStores`); the real controller runs.
 */
export async function startSurfacesRuntime(
  fixture: SurfacesFixture,
  provider: ConversationProvider,
  options: {
    readonly classifierClient?: NonNullable<Overrides["classifierClient"]>;
    readonly activity?: NonNullable<Overrides["activity"]>;
    readonly deliveryFaults?: NonNullable<Overrides["deliveryFaults"]>;
    /** Receives each launched Pi's stdout. */
    readonly onPiLaunch?: (stdout: Readable) => void;
    /** Further launch options, such as a timer a case configures. */
    readonly helmLaunch?: NonNullable<Overrides["helmLaunch"]>;
  } = {},
) {
  const stores =
    options.classifierClient === undefined ? undefined : await classifierTestStores(fixture);
  const scripted = await createScriptedPiResponsesProvider({ baseUrl: provider.baseUrl });
  const close = async () => {
    await rm(scripted.root, { recursive: true, force: true });
  };
  try {
    const lane: Lane = await startRuntime(fixture, {
      helmLaunch: {
        ...sourceTreeHelmLaunch(),
        responseTimeoutMs: 240_000,
        ambientEnv: { ...process.env, ...scripted.environmentOverlay },
        spawn: (command, env) => {
          const child = nodePiWorkerSpawn(command, env);
          options.onPiLaunch?.(child.stdout);
          return child;
        },
        ...(stores === undefined ? {} : { classifierStores: () => stores }),
        ...options.helmLaunch,
      },
      ...(options.classifierClient === undefined
        ? {}
        : { classifierClient: options.classifierClient }),
      ...(options.activity === undefined ? {} : { activity: options.activity }),
      ...(options.deliveryFaults === undefined ? {} : { deliveryFaults: options.deliveryFaults }),
    });
    return { lane, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// ---- the browser ----

interface PwLocator {
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  count(): Promise<number>;
  first(): PwLocator;
  locator(selector: string): PwLocator;
  getByLabel(label: string): PwLocator;
  textContent(): Promise<string | null>;
  waitFor(options: {
    state: "visible" | "attached" | "detached" | "hidden";
    timeout?: number;
  }): Promise<void>;
}
interface PwPage {
  on(event: "pageerror", callback: (error: Error) => void): void;
  on(event: "console", callback: (message: { type(): string; text(): string }) => void): void;
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  close(): Promise<void>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  addInitScript(script: (() => void) | { readonly content: string }): Promise<void>;
  locator(selector: string): PwLocator;
  focus(selector: string): Promise<void>;
  keyboard: { type(text: string): Promise<void>; insertText(text: string): Promise<void> };
  waitForFunction<A>(
    fn: (arg: A) => boolean,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}
export interface PwBrowser {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
const requireClient = createRequire(join(REPO, "packages/client-compiler/package.json"));
export const { chromium } = requireClient("playwright") as {
  chromium: {
    launch(options: {
      channel: "chrome";
      headless: true;
      args: readonly string[];
    }): Promise<PwBrowser>;
  };
};

let failFast: (() => Error | undefined) | undefined;
/** Every later `until` stops as soon as `probe` reports a failure (the scripted provider's). */
export function failFastOn(probe: (() => Error | undefined) | undefined): void {
  failFast = probe;
}

/**
 * The embedded panel sits in `HelmRoot`'s wrapper inside the Helm aside's mount (`[data-helm]`); the
 * standalone one under `[data-helm-standalone]`.
 */
export const PANEL = "[data-helm] > [data-helm-root] > [data-helm-panel]";
const STANDALONE = "[data-helm-standalone]";
const STANDALONE_PANEL = `${STANDALONE} [data-helm-panel]`;
const panelSelector = (standalone: boolean) => (standalone ? STANDALONE_PANEL : PANEL);
export const toolMount = (programId: string) => `[data-helm-workspace-tool-mount="${programId}"]`;
export const toolPanel = (programId: string) => `[data-helm-workspace-tool="${programId}"]`;

/**
 * Studio starts closed in a fresh tab (`karst.helm.open` unset). These tabs drive the panel, so
 * each starts as a tab that chose Studio open; a later Hide stores "false", which reloads keep.
 */
function openStudioByDefault(): void {
  try {
    if (sessionStorage.getItem("karst.helm.open") === null)
      sessionStorage.setItem("karst.helm.open", "true");
  } catch {
    // An opaque-origin frame has no storage.
  }
}

/** One Chrome tab on the project with its errors and console kept for failure reports. */
/** `init` runs before the page's own scripts: a function, or script text when it needs a value. */
export async function openTab(
  browser: PwBrowser,
  url: string,
  init?: (() => void) | { readonly content: string },
) {
  const page = await browser.newPage();
  const errors: string[] = [];
  const consoleLines: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  await page.addInitScript(openStudioByDefault);
  if (init !== undefined) await page.addInitScript(init);
  await page.goto(url);
  const dump = async (): Promise<string> => {
    const seen = await page
      .evaluate(() => {
        const strip = (element: Element | null) =>
          element === null
            ? null
            : element.outerHTML.replace(/ class="[^"]*"/gu, "").replace(/<!---->/gu, "");
        return {
          main: strip(document.querySelector("[data-project-application]")),
          standalone: document.querySelector("[data-helm-standalone]") !== null,
          workspace: [...document.querySelectorAll("[data-helm-workspace]")].map(strip),
          status: [...document.querySelectorAll("[data-helm-status]")].map(strip),
          transcript: [...document.querySelectorAll("[data-helm-transcript]")].map(
            (element) => element.textContent,
          ),
          diagnostic: document.querySelector("[data-project-diagnostic]")?.textContent ?? null,
        };
      })
      .catch(String);
    return `${JSON.stringify({ errors, console: consoleLines.slice(-30) })}\nPAGE ${JSON.stringify(seen).slice(0, 16_000)}`;
  };
  /**
   * Waits until `fn(arg)` is true in the page; reports the page when it never is, or at once when
   * the scripted provider failed (`failFastOn`).
   */
  const until = async <A>(
    label: string,
    fn: (arg: A) => boolean,
    arg: A,
    timeout = 90_000,
  ): Promise<void> => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const failed = failFast?.();
      if (failed !== undefined)
        throw new Error(
          `${label}: the scripted provider failed: ${failed.message}\n${await dump()}`,
        );
      try {
        await page.waitForFunction(fn, arg, {
          timeout: Math.max(1, Math.min(2_000, deadline - Date.now())),
        });
        return;
      } catch (error) {
        if (Date.now() >= deadline) throw new Error(`${label}: ${await dump()}`, { cause: error });
      }
    }
  };
  /** Text of the first element matching `selector`, or null. */
  const text = (selector: string) =>
    page.evaluate((at) => document.querySelector(at)?.textContent ?? null, selector);
  const untilText = (selector: string, expected: string, timeout?: number) =>
    until(
      `${selector} never read ${expected}`,
      ([at, value]) => document.querySelector(at)?.textContent === value,
      [selector, expected] as const,
      timeout,
    );
  const exists = (selector: string) =>
    page.evaluate((at) => document.querySelector(at) !== null, selector);
  const count = (selector: string) =>
    page.evaluate((at) => document.querySelectorAll(at).length, selector);
  /** Tags each matched element so `marked` can tell a kept DOM node from a re-created one. */
  const mark = (selectors: readonly string[]) =>
    page.evaluate((list) => {
      for (const at of list) {
        const element = document.querySelector(at) as unknown as { __u4?: string } | null;
        if (element === null) throw new Error(`nothing to mark at ${at}`);
        element.__u4 = at;
      }
    }, selectors);
  const marked = (selectors: readonly string[]) =>
    page.evaluate(
      (list) =>
        list.filter(
          (at) => (document.querySelector(at) as unknown as { __u4?: string } | null)?.__u4 === at,
        ),
      selectors,
    );
  const status = (programId: string, field: string) =>
    page.evaluate(
      ([id, name]) => {
        const line = document.querySelector(
          `[data-helm-workspace-tool="${id}"] [data-program-status-field="${name}"]`,
        );
        return line === null
          ? null
          : { state: line.getAttribute("data-state"), text: line.textContent ?? "" };
      },
      [programId, field] as const,
    );
  const untilStatus = (programId: string, field: string, state: string, timeout?: number) =>
    until(
      `${programId} ${field} never ${state}`,
      ([id, name, value]) =>
        document
          .querySelector(`[data-helm-workspace-tool="${id}"] [data-program-status-field="${name}"]`)
          ?.getAttribute("data-state") === value,
      [programId, field, state] as const,
      timeout,
    );
  const clientId = () =>
    page.evaluate(() => document.documentElement.getAttribute("data-project-client"));
  return {
    page,
    errors,
    consoleLines,
    dump,
    until,
    text,
    untilText,
    exists,
    count,
    mark,
    marked,
    status,
    untilStatus,
    clientId,
  };
}

export type Tab = Awaited<ReturnType<typeof openTab>>;

/** Wait for the embedded (application) panel, with its link live. */
export async function embeddedPanel(tab: Tab, timeout = 120_000): Promise<void> {
  await tab.until(
    "embedded panel never connected",
    (at) => {
      const panel = document.querySelector(at);
      return (
        panel !== null &&
        panel.closest("[data-helm-standalone]") === null &&
        panel.getAttribute("data-link") === "open"
      );
    },
    PANEL,
    timeout,
  );
}

/** The visible panel: the standalone one while it shows, else the embedded one. */
function panelOf(tab: Tab, standalone = false): PwLocator {
  return tab.page.locator(panelSelector(standalone));
}

/**
 * Prepare an idle conversation through the service for tests that need its identity before sending:
 * the panel's selection, or a new one when it has none. `fresh`: always a new one, also when the
 * panel already selected another (an application chat on the page takes a panel with no selection,
 * and a new tab opens the browser's last chat or the project's newest).
 */
export async function ensureConversation(
  tab: Tab,
  standalone = false,
  fresh = false,
): Promise<string> {
  const conversationId = await tab.page.evaluate(async (create) => {
    const channel = (
      globalThis as unknown as Record<
        symbol,
        import("../../../chat/src/binding").ConversationsChannel
      >
    )[Symbol.for("karst.helm.page-channel.v2")]!;
    const selection = (
      globalThis as unknown as Record<
        symbol,
        import("../../../helm/src/panel/selection").ConversationSelection
      >
    )[Symbol.for("karst.helm.page-selection.v1")]!;
    if (create || selection.current() === null) {
      const result = await channel.create();
      if (!result.ok) throw new Error(JSON.stringify(result));
      selection.select(result.conversationId);
    }
    const selected = selection.current()!;
    // Creating a conversation writes its row without starting Pi; `start` launches it.
    const result = await channel.command(selected, { type: "start" });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return selected;
  }, fresh);
  await tab.until(
    "no conversation was selected",
    ([at, expected]) => {
      const panel = document.querySelector(at);
      const active = panel
        ?.querySelector("[data-helm-active-conversation]")
        ?.getAttribute("data-helm-active-conversation");
      return (
        panel?.getAttribute("data-attachment") === "browser" &&
        !!active &&
        (expected === null || active === expected)
      );
    },
    [panelSelector(standalone), fresh ? conversationId : null] as const,
    240_000,
  );
  const selected = await selectedSession(tab);
  if (selected === null) throw new Error("the tab selects no conversation");
  return selected;
}

/**
 * The conversation id this tab's panel selects, or null. Selection is per tab and client-side:
 * the panel keeps it in the tab's sessionStorage.
 */
export async function selectedSession(tab: Tab): Promise<string | null> {
  return await tab.page.evaluate(() => {
    try {
      return sessionStorage.getItem("karst.helm.selected-session.v1");
    } catch {
      return null;
    }
  });
}

/**
 * Replaces the text of the panel's composer input (a `contenteditable` editor) with `message`
 * typed after its chips, which stay: a fill would remove them with the text.
 */
export async function typeAfterChips(tab: Tab, message: string, standalone = false): Promise<void> {
  await tab.page.evaluate(
    (selector) => {
      const editor = document.querySelector<HTMLElement>(selector)!;
      for (const node of [...editor.childNodes])
        if (!(node instanceof Element && node.hasAttribute("data-chat-chip"))) node.remove();
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    },
    `${panelSelector(standalone)} [data-conversation-input]`,
  );
  await tab.page.keyboard.insertText(message);
}

/** Send `message` from the panel's composer, after the chips its draft holds. */
export async function sendPrompt(tab: Tab, message: string, standalone = false): Promise<void> {
  await typeAfterChips(tab, message, standalone);
  await panelOf(tab, standalone).locator('[data-helm-action="send"]').click();
}

/** Helm texts the panel shows, oldest first. */
export async function assistantTexts(tab: Tab, standalone = false): Promise<string[]> {
  return await tab.page.evaluate(
    (at) =>
      [
        // Compact transcripts render assistant messages; full ones a turn's earlier text and
        // its final answer.
        ...document.querySelectorAll(
          `${at} [data-helm-message="assistant"] [data-helm-part="text"], ${at} [data-activity-entry="text"] [data-helm-part="text"], ${at} [data-helm-final-answer]`,
        ),
      ].map((part) => {
        const blocks = [...part.querySelectorAll<HTMLElement>("[data-markdown-raw]")];
        return blocks.length === 0
          ? (part.textContent ?? "")
          : blocks.map((block) => block.dataset.markdownRaw ?? "").join("");
      }),
    panelSelector(standalone),
  );
}

/** Wait until the panel's Pi turn is idle and its last assistant text is `text`. */
export async function untilReply(
  tab: Tab,
  text: string,
  standalone = false,
  timeout = 180_000,
): Promise<void> {
  await tab.until(
    `reply ${text} never arrived`,
    ([at, expected]) => {
      const panel = document.querySelector(at);
      const parts = [
        ...(panel?.querySelectorAll(
          '[data-helm-message="assistant"] [data-helm-part="text"], [data-activity-entry="text"] [data-helm-part="text"], [data-helm-final-answer]',
        ) ?? []),
      ];
      const last = parts.at(-1);
      const blocks =
        last === undefined ? [] : [...last.querySelectorAll<HTMLElement>("[data-markdown-raw]")];
      const shown =
        last === undefined
          ? ""
          : blocks.length === 0
            ? (last.textContent ?? "")
            : blocks.map((block) => block.dataset.markdownRaw ?? "").join("");
      return panel?.getAttribute("data-connection") !== "running" && shown === expected;
    },
    [panelSelector(standalone), text] as const,
    timeout,
  );
}

/** POST one program workspace or generation route from the page, as the panel does. */
export async function pagePost(tab: Tab, path: string, body: Record<string, unknown>) {
  return await tab.page.evaluate(
    async ([at, payload]) => {
      const clientId = document.documentElement.getAttribute("data-project-client") ?? "";
      const response = await fetch(at, {
        method: "POST",
        headers: { "content-type": "application/json", "x-karst-project-client": clientId },
        body: JSON.stringify({ revision: 1, ...payload }),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* uncoded */
      }
      return { status: response.status, body: parsed as any };
    },
    [path, body] as const,
  );
}

export function assertProvider(provider: ConversationProvider): void {
  if (provider.failure !== undefined) throw provider.failure;
}

/** Wait for `probe` with a report when it never holds. */
export async function poll<T>(
  label: string,
  probe: () => Promise<T>,
  accept: (value: T) => boolean,
  timeout = 90_000,
): Promise<T> {
  let last: T | undefined;
  try {
    await expect
      .poll(
        async () => {
          last = await probe();
          return accept(last);
        },
        { timeout, interval: 150 },
      )
      .toBe(true);
  } catch (error) {
    throw new Error(`${label}: last ${JSON.stringify(last)}`, { cause: error });
  }
  return last!;
}

// ---- conversation transcripts (`karst/chat`) ----

/** A scripted step that reads the mount names and captures the program bound to `name`. */
export function boundProgram(name: string, capture: (programId: string) => void): ScriptStep {
  return {
    kind: "call",
    name: "read_programs",
    arguments: { query: { kind: "list" } },
    expectResult: (result) => {
      const mount = (
        (result as Record<string, any>).value?.mounts as Record<string, any>[] | undefined
      )?.find((row) => row.name === name);
      expect(mount?.programId, JSON.stringify(result)).toEqual(expect.any(String));
      capture(mount!.programId as string);
    },
  };
}

/** What the transcript at `at` shows. */
export function transcriptOf(tab: Tab, at: string) {
  return tab.page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const texts = (part: string) =>
      [...(root?.querySelectorAll(part) ?? [])].map((element) => {
        const blocks = [...element.querySelectorAll<HTMLElement>("[data-markdown-raw]")];
        return blocks.length === 0
          ? (element.textContent ?? "").trim()
          : blocks.map((block) => block.dataset.markdownRaw ?? "").join("");
      });
    return {
      id: root?.getAttribute("data-conversation-transcript") ?? null,
      user: texts('[data-helm-message="user"]'),
      helm: texts(
        '[data-helm-message="assistant"] [data-helm-part="text"], [data-activity-entry="text"] [data-helm-part="text"], [data-helm-final-answer]',
      ),
      tools: [...(root?.querySelectorAll("[data-conversation-tool]") ?? [])].map(
        (line) =>
          `${line.getAttribute("data-conversation-tool") ?? ""}:${line.getAttribute("data-status") ?? ""}`,
      ),
      stop: root !== null && root.querySelector('[data-conversation-action="stop"]') !== null,
    };
  }, at);
}

/** Wait until the transcript at `at` is idle (no Stop) and its last assistant text is `text`. */
export async function untilChatReply(
  tab: Tab,
  at: string,
  text: string,
  timeout = 180_000,
): Promise<void> {
  await tab.until(
    `chat reply ${text} never arrived`,
    ([selector, expected]) => {
      const root = document.querySelector(selector);
      if (root === null || root.querySelector('[data-conversation-action="stop"]') !== null)
        return false;
      const last = [
        ...root.querySelectorAll(
          '[data-helm-message="assistant"] [data-helm-part="text"], [data-activity-entry="text"] [data-helm-part="text"], [data-helm-final-answer]',
        ),
      ].at(-1);
      if (last === undefined) return false;
      const blocks = [...last.querySelectorAll<HTMLElement>("[data-markdown-raw]")];
      return (
        (blocks.length === 0
          ? (last.textContent ?? "")
          : blocks.map((block) => block.dataset.markdownRaw ?? "").join("")) === expected
      );
    },
    [at, text] as const,
    timeout,
  );
}

export async function untilComposer(tab: Tab, at: string, timeout = 120_000): Promise<void> {
  await tab.until(
    `the transcript at ${at} never showed its composer`,
    (selector) => document.querySelector(`${selector} [data-conversation-composer]`) !== null,
    at,
    timeout,
  );
}

/** Type `text` into the transcript's composer and press Send. */
export async function sendIn(tab: Tab, at: string, text: string): Promise<void> {
  const page = tab.page as unknown as Page;
  await page.locator(at).getByLabel("Message", { exact: true }).fill(text);
  await page.locator(`${at} [data-conversation-action="send"]`).click();
}
