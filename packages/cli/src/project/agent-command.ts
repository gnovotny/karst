import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isProjectBoundaryDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  agentProviderClientUnavailable,
  controlProtocolFailed,
  isProjectServiceDiagnosticError,
  projectServiceRequired,
  acceptKarstConfiguration,
  locateProjectRoot,
  probeFixedControlSocket,
  type LocatedProjectRoot,
  type ProjectAgentAttachmentGrant,
  type ProjectControlStatus,
  conversationStoreDirectory,
  listDevelopmentConversations,
  providerSessionSelectionRefused,
  type ProjectServiceDiagnosticError,
} from "@karst/project-service";
import {
  ProviderCommandError,
  buildProviderCommand,
  prepareProviderConfiguration,
  preflightProviderClient,
  writeProviderConfiguration,
  type ProviderCapabilityPreflight,
  type ProviderCommand,
  type PreparedProviderConfiguration,
  type ProviderConfigurationPort,
  type AgentMcpProxyLaunch,
  type ResolvedProviderSelection,
  AGENT_PROVIDER_HARNESSES,
  composeProviderEnvironment,
  type AgentProviderHarness,
  needsPiDefaults,
  nodeAgentProviderPreferencesStore,
  observePiDefaults,
  rememberedProviderSelection,
  sameProviderSelection,
  savedProviderSelection,
  type ProviderSelectionDefaults,
  type RememberedProviderSelection,
  type AgentProviderPreferencesStore,
  CLAUDE_EXECUTABLE,
  ensureAgentConfigurationDirectory,
  nodeProbeProviderHelp,
  nodeProviderConfigurationFiles,
  nodeProviderProcess,
  removeProviderConfiguration,
} from "@karst/project-service/agent-provider";

import { verifyAttachedAgentGrant } from "./agent-system-prompt.js";
import {
  nodeProjectCommandDependencies,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";
import {
  attachAgentControl,
  detachAgentControl,
  providerSessionControl,
} from "./control-client.js";
import {
  ClaudeSessionSelectionError,
  createClaudeSessionProfile,
  latestClaudeSession,
  listClaudeSessions,
  promptClaudeSession,
  type ClaudeSessionChoice,
} from "./claude-session-profile.js";
import {
  latestTerminalPiSession,
  promptTerminalPiSession,
  TerminalPiSessionSelectionError,
  type TerminalPiSessionChoice,
} from "./terminal-pi-session.js";

export const AGENT_USAGE =
  `usage: karst agent [--harness <${AGENT_PROVIDER_HARNESSES.join("|")}>] ` +
  "[--model <id>] [--thinking <level>] [--continue | --resume] [<prompt>...]";

export interface RunningProvider {
  readonly pid?: number;
  readonly wait: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  kill(signal?: NodeJS.Signals): void;
}

export interface AgentCommandDependencies extends ProjectCommandDependencies {
  readonly launchProvider: (command: ProviderCommand) => RunningProvider;
  /** `claude --help` for Claude's capability preflight; the pinned Pi is never probed. */
  readonly probeClaudeHelp: () => Promise<string>;
  readonly files: ProviderConfigurationPort;
  readonly ambientEnv: Readonly<Record<string, string | undefined>>;
  readonly preferences: AgentProviderPreferencesStore;
  /** The Pi model and reasoning when neither the arguments nor the saved preference name one. */
  readonly piDefaults: (
    project: LocatedProjectRoot,
  ) => Promise<ProviderSelectionDefaults | undefined>;
  readonly agentMcpProxyLaunch?: () => AgentMcpProxyLaunch;
  readonly piExtensionPath?: () => string;
  readonly choosePiSession?: (
    choices: readonly TerminalPiSessionChoice[],
    out: (line: string) => void,
  ) => Promise<string>;
  readonly chooseClaudeSession?: (
    choices: readonly ClaudeSessionChoice[],
    out: (line: string) => void,
  ) => Promise<string>;
}

function renderStartupComposition(grant: ProjectAgentAttachmentGrant): string {
  const options = grant.instructionSet.length === 0 ? "default" : grant.instructionSet.join(",");
  return `protocols=${grant.protocolIds.join(",")} instructionSet=${options}`;
}

function reportAttachmentStatus(
  dependencies: AgentCommandDependencies,
  status: ProjectControlStatus,
  grant: ProjectAgentAttachmentGrant,
): void {
  dependencies.io.out(`agent: attached ${grant.attachmentId}`);
  dependencies.io.out(
    `snapshot: sessionId=${grant.snapshot.head.sessionId} epoch=${grant.snapshot.head.walEpoch} ` +
      `seq=${grant.snapshot.head.seq}`,
  );
  dependencies.io.out(`startup: ${renderStartupComposition(grant)}`);
  const configuration = status.configuration;
  if (configuration.state === "restart-required") {
    dependencies.io.out(
      `warning: configuration restart-required; using active startup ${renderStartupComposition(grant)} ` +
        `activeDigest=${configuration.activeDigest} observedDigest=${configuration.observedDigest}`,
    );
  }
}

async function attemptIndependent(work: () => Promise<void>): Promise<unknown> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return error;
  }
}

async function stopAndWait(provider: RunningProvider): Promise<void> {
  provider.kill("SIGTERM");
  let escalation: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      provider.wait,
      new Promise<void>((resolve) => {
        escalation = setTimeout(() => {
          provider.kill("SIGKILL");
          resolve();
        }, 5_000);
      }),
    ]).catch(() => undefined);
    await provider.wait.catch(() => undefined);
  } finally {
    if (escalation !== undefined) clearTimeout(escalation);
  }
}

function nodeLaunchProvider(
  command: ProviderCommand,
  ambient: Readonly<Record<string, string | undefined>>,
): RunningProvider {
  const { file, args } = nodeProviderProcess(command);
  const child = spawn(file, [...args], {
    cwd: command.cwd,
    env: composeProviderEnvironment({
      harness: command.harness,
      ambient,
      overlay: command.environmentOverlay,
    }),
    stdio: "inherit",
  });
  const wait: RunningProvider["wait"] = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  return Object.freeze({
    pid: child.pid,
    wait,
    kill(signal: NodeJS.Signals = "SIGTERM") {
      child.kill(signal);
    },
  });
}

export function nodeAgentCommandDependencies(): AgentCommandDependencies {
  const base = nodeProjectCommandDependencies();
  const ambient = process.env;
  return {
    ...base,
    files: nodeProviderConfigurationFiles(),
    ambientEnv: ambient,
    preferences: nodeAgentProviderPreferencesStore(),
    piDefaults: (project) => observePiDefaults(project.root, ambient),
    launchProvider: (command) => nodeLaunchProvider(command, ambient),
    probeClaudeHelp: () => nodeProbeProviderHelp(CLAUDE_EXECUTABLE),
    agentMcpProxyLaunch,
    piExtensionPath,
    choosePiSession: promptTerminalPiSession,
    chooseClaudeSession: promptClaudeSession,
  };
}

function parseAgentArgs(args: readonly string[]): ParsedAgentArgs | undefined {
  const values = new Map<string, string>();
  let session: ParsedAgentArgs["session"];
  let initialPrompt: string | undefined;
  for (let index = 0; index < args.length;) {
    const flag = args[index]!;
    if (!flag.startsWith("-")) {
      // Flags come first; every remaining word is the initial prompt.
      initialPrompt = args.slice(index).join(" ");
      if (initialPrompt.trim().length === 0 || initialPrompt.includes("\0")) return undefined;
      break;
    }
    if (flag === "--continue" || flag === "--resume") {
      if (session !== undefined) return undefined;
      session = flag === "--continue" ? "continue" : "resume";
      index += 1;
      continue;
    }
    const canonicalFlag = flag === "--reasoning" ? "--thinking" : flag;
    if (
      canonicalFlag !== "--harness" &&
      canonicalFlag !== "--model" &&
      canonicalFlag !== "--thinking"
    ) {
      return undefined;
    }
    const value = args[index + 1];
    if (
      value === undefined ||
      values.has(canonicalFlag) ||
      value.length === 0 ||
      value.includes("\0")
    )
      return undefined;
    values.set(canonicalFlag, value);
    index += 2;
  }
  // Claude's `--resume [id]` would read a following prompt as its session search term.
  if (initialPrompt !== undefined && session === "resume") return undefined;
  return Object.freeze({
    harness: values.get("--harness"),
    model: values.get("--model"),
    reasoning: values.get("--thinking"),
    session,
    initialPrompt,
  });
}

type ParsedAgentArgs = {
  readonly harness?: string;
  readonly model?: string;
  readonly reasoning?: string;
  readonly session?: "continue" | "resume";
  readonly initialPrompt?: string;
};

function piExtensionPath(): string {
  return fileURLToPath(new URL("./karst-mcp.js", import.meta.url));
}

function agentMcpProxyLaunch(): AgentMcpProxyLaunch {
  return Object.freeze({
    command: process.execPath,
    args: Object.freeze([fileURLToPath(new URL("./agent-mcp-proxy-main.js", import.meta.url))]),
  });
}

interface SelectedProviderClient {
  readonly selection: ResolvedProviderSelection;
  readonly preflight: ProviderCapabilityPreflight;
  /** The model came from `piDefaults`: it is not saved, which would pin today's newest model. */
  readonly defaulted: boolean;
}

/** An absent or incompatible client is the operator's to repair, never a system fault. */
function providerClientDiagnostic(
  harness: AgentProviderHarness,
  error: ProviderCommandError,
): ProjectServiceDiagnosticError | undefined {
  if (error.reason === "client-missing") {
    return agentProviderClientUnavailable([harness], "client-missing", error.detail, error);
  }
  if (error.reason === "capability-unsupported") {
    return agentProviderClientUnavailable([harness], "client-unusable", error.detail, error);
  }
  return undefined;
}

/**
 * The agent client to launch: an explicit `--harness`, else the remembered one, else the default
 * (Pi). The pinned Pi needs no probe; Claude's `--help` must prove every Claude spelling.
 */
async function selectProviderClient(input: {
  readonly project: LocatedProjectRoot;
  readonly parsed: ParsedAgentArgs;
  readonly remembered: RememberedProviderSelection | null;
  readonly dependencies: AgentCommandDependencies;
}): Promise<SelectedProviderClient> {
  const { project, parsed, remembered, dependencies } = input;
  const defaulted = needsPiDefaults(parsed, remembered);
  // Pi's configuration unreadable: Pi starts on the fixed default and reports the problem itself.
  const piDefaults = defaulted
    ? await dependencies.piDefaults(project).catch(() => undefined)
    : undefined;
  const selection = rememberedProviderSelection(parsed, remembered, piDefaults);
  try {
    const preflight = await preflightProviderClient(selection, {
      help: () => dependencies.probeClaudeHelp(),
    });
    return Object.freeze({ selection, preflight, defaulted });
  } catch (error) {
    if (error instanceof ProviderCommandError) {
      throw providerClientDiagnostic(selection.harness, error) ?? error;
    }
    throw error;
  }
}

async function serviceStillRunning(project: LocatedProjectRoot): Promise<boolean> {
  try {
    return (await lstat(project.controlSocketPath)).isSocket();
  } catch {
    return false;
  }
}

async function waitForServiceLoss(project: LocatedProjectRoot, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    if (!(await serviceStillRunning(project))) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function isAuthoritativeAttachmentRelease(error: unknown): boolean {
  if (isProjectBoundaryDiagnosticError(error) && error.code === "KST_PROJECT_SERVICE_NOT_RUNNING")
    return true;
  return isProjectServiceDiagnosticError(error) && error.code === "KST_AGENT_ATTACHMENT_REFUSED";
}

async function detachBestEffort(
  project: LocatedProjectRoot,
  dependencies: AgentCommandDependencies,
  grant: { readonly attachmentId: string; readonly credential: string },
): Promise<void> {
  try {
    await detachAgentControl(project, dependencies.controlChannel, grant);
  } catch (error) {
    if (isAuthoritativeAttachmentRelease(error)) return;
    throw error;
  }
}

async function selectExactTerminalPiSession(
  project: LocatedProjectRoot,
  dependencies: AgentCommandDependencies,
  grant: { readonly attachmentId: string; readonly credential: string },
  mode: "continue" | "resume",
): Promise<{ readonly id: string; readonly path: string }> {
  // A terminal attaches only to Helm-owned conversations (U9): application and program ones are never offered.
  const sessions = await listDevelopmentConversations(project.root, project.karstDirectory);
  try {
    if (mode === "continue") {
      const latest = latestTerminalPiSession(sessions);
      return { id: latest.id, path: latest.path };
    }
    const choices = await Promise.all(
      sessions.map(async (session) =>
        Object.freeze({
          session,
          inUse:
            (
              await providerSessionControl(project, dependencies.controlChannel, {
                action: "status",
                ...grant,
                provider: "pi",
                sessionId: session.id,
              })
            ).inUse === true,
        }),
      ),
    );
    const chosenId = await (dependencies.choosePiSession ?? promptTerminalPiSession)(
      choices,
      dependencies.io.out,
    );
    const selected = sessions.find((session) => session.id === chosenId);
    if (selected === undefined) {
      throw new TerminalPiSessionSelectionError(
        "selection-unavailable",
        "the chosen Pi session is not in this project",
      );
    }
    return { id: selected.id, path: selected.path };
  } catch (error) {
    if (error instanceof TerminalPiSessionSelectionError) {
      throw providerSessionSelectionRefused("pi", error.reason);
    }
    throw error;
  }
}

async function selectExactTerminalClaudeSession(
  project: LocatedProjectRoot,
  dependencies: AgentCommandDependencies,
  grant: { readonly attachmentId: string; readonly credential: string },
  mode: "continue" | "resume",
): Promise<ClaudeSessionChoice> {
  const sessions = await listClaudeSessions(project);
  try {
    if (mode === "continue") return latestClaudeSession(sessions);
    const choices = await Promise.all(
      sessions.map(async (session) =>
        Object.freeze({
          ...session,
          inUse:
            (
              await providerSessionControl(project, dependencies.controlChannel, {
                action: "status",
                ...grant,
                provider: "claude",
                sessionId: session.id,
              })
            ).inUse === true ||
            (
              await providerSessionControl(project, dependencies.controlChannel, {
                action: "status",
                ...grant,
                provider: "claude",
                sessionId: `profile:${basename(session.profile)}`,
              })
            ).inUse === true,
        }),
      ),
    );
    const chosenId = await (dependencies.chooseClaudeSession ?? promptClaudeSession)(
      choices,
      dependencies.io.out,
    );
    const selected = sessions.filter((session) => session.id === chosenId);
    if (selected.length !== 1) {
      throw new ClaudeSessionSelectionError(
        "selection-unavailable",
        "the chosen Claude conversation is not unique in this project",
      );
    }
    return selected[0]!;
  } catch (error) {
    if (error instanceof ClaudeSessionSelectionError)
      throw providerSessionSelectionRefused("claude", error.reason);
    throw error;
  }
}

export async function runAgentCli(
  args: readonly string[],
  dependencies: AgentCommandDependencies = nodeAgentCommandDependencies(),
): Promise<number> {
  const parsed = parseAgentArgs(args);
  if (parsed === undefined) {
    dependencies.io.error(AGENT_USAGE);
    return 2;
  }
  try {
    const project = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    let attached: Awaited<ReturnType<typeof attachAgentControl>>;
    let selected: SelectedProviderClient;
    let remembered: RememberedProviderSelection | null;
    try {
      const probe = await probeFixedControlSocket(
        project,
        dependencies.projectFs,
        dependencies.browserProfile,
      );
      if (probe.kind === "absent") throw projectServiceRequired(project.root);
      // Selected before the attach: the grant's prompt teaches only the client's own tools.
      remembered = await dependencies.preferences.read(project);
      selected = await selectProviderClient({ project, parsed, remembered, dependencies });
      attached = await attachAgentControl(
        project,
        dependencies.controlChannel,
        undefined,
        selected.selection.harness === "pi" ? undefined : selected.selection.harness,
      );
    } catch (error) {
      if (
        isProjectBoundaryDiagnosticError(error) &&
        error.code === "KST_PROJECT_SERVICE_NOT_RUNNING"
      ) {
        await acceptKarstConfiguration(project, dependencies.projectFs);
      }
      throw error;
    }
    const rawAttachment = Object.freeze({
      attachmentId: attached.attachment.attachmentId,
      credential: attached.attachment.credential,
    });
    let shutdown: ReturnType<AgentCommandDependencies["waitForShutdown"]> | undefined;
    const abort = new AbortController();
    let provider: RunningProvider | undefined;
    let workflowExit: number | undefined;
    let materialized: PreparedProviderConfiguration | undefined;
    let workflowFailure: unknown;
    let providerSessionHeld = false;
    let providerPid: number | undefined;
    let providerSessionReservationToken: string | undefined;
    let providerHarness: AgentProviderHarness | undefined;
    try {
      shutdown = dependencies.waitForShutdown();
      const grant = verifyAttachedAgentGrant(attached.attachment);
      reportAttachmentStatus(dependencies, attached.status, grant);
      const selection = selected.selection;
      providerHarness = selection.harness;
      const claimInput = { attachmentId: grant.attachmentId, credential: grant.credential };
      const exactPiSession =
        selection.harness === "pi" && parsed.session !== undefined
          ? await selectExactTerminalPiSession(project, dependencies, claimInput, parsed.session)
          : undefined;
      const exactClaudeSession =
        selection.harness === "claude" && parsed.session !== undefined
          ? await selectExactTerminalClaudeSession(
              project,
              dependencies,
              claimInput,
              parsed.session,
            )
          : undefined;
      const claudeProfile =
        selection.harness === "claude"
          ? (exactClaudeSession?.profile ??
            (await createClaudeSessionProfile(
              project,
              grant.attachmentId,
              dependencies.ambientEnv,
            )))
          : undefined;
      const claudeProfileClaimId =
        claudeProfile === undefined ? undefined : `profile:${basename(claudeProfile)}`;
      if (exactPiSession !== undefined) {
        await providerSessionControl(project, dependencies.controlChannel, {
          action: "claim",
          ...claimInput,
          provider: "pi",
          sessionId: exactPiSession.id,
        });
        providerSessionHeld = true;
      } else if (selection.harness === "pi") {
        const reservation = await providerSessionControl(project, dependencies.controlChannel, {
          action: "reserve-transition",
          ...claimInput,
          provider: "pi",
        });
        providerSessionReservationToken = reservation.reservationToken;
        providerSessionHeld = true;
      } else {
        // The profile claim prevents another Karst Claude process from opening any session in
        // this profile. The exact resume target is also claimed before Claude opens its JSONL.
        await providerSessionControl(project, dependencies.controlChannel, {
          action: "claim",
          ...claimInput,
          provider: "claude",
          sessionId: claudeProfileClaimId!,
        });
        providerSessionHeld = true;
        if (exactClaudeSession !== undefined) {
          await providerSessionControl(project, dependencies.controlChannel, {
            action: "claim",
            ...claimInput,
            provider: "claude",
            sessionId: exactClaudeSession.id,
          });
        }
      }
      const configDirectory = await ensureAgentConfigurationDirectory(
        project,
        dependencies.projectFs,
        dependencies.files,
      );
      materialized = prepareProviderConfiguration({
        configDirectory,
        client: {
          socketPath: join(project.socketsDirectory, "agent.sock"),
          credential: grant.credential,
        },
        proxy: dependencies.agentMcpProxyLaunch?.() ?? agentMcpProxyLaunch(),
        selection,
        tools: grant.manifest.tools,
        systemPrompt: grant.prompt,
        // A terminal grant carries TERMINAL_CONVERSATION_POLICY_V1, role `project`: it gets update_plan.
        piPlanTool: selection.harness === "pi",
        // Pi's bridge reads it; a Claude launch's web tools are `claudeWebTools` below.
        piAgentNetwork: grant.agentNetwork,
        providerClaim: {
          controlSocketPath: project.controlSocketPath,
          attachmentId: grant.attachmentId,
        },
        ...(providerSessionReservationToken === undefined
          ? {}
          : { providerSessionReservationToken }),
      });
      await writeProviderConfiguration(materialized, dependencies.files);
      const builtCommand = buildProviderCommand({
        selection,
        preflight: selected.preflight,
        workspace: project.root,
        systemPromptPath: materialized.systemPromptPath,
        mcpConfigPath: materialized.mcpConfigPath,
        tools: grant.manifest.tools,
        // Under "allowlist" the web tools stay off: their reach cannot be limited to the list. This
        // is the only launch that enables them: a terminal grant always carries
        // TERMINAL_CONVERSATION_POLICY_V1, which denies no network, and a service conversation (a
        // member's included) runs Pi, which has none.
        claudeWebTools: grant.agentNetwork === "full",
        claudeSettingsPath: materialized.claudeSettingsPath,
        piExtensionPath:
          selection.harness === "pi"
            ? (dependencies.piExtensionPath?.() ?? piExtensionPath())
            : undefined,
        claudeSessionId: exactClaudeSession?.id,
        piPresentationProfile:
          selection.harness === "pi"
            ? dependencies.ambientEnv.KARST_PI_PRESENTATION_PROFILE
            : undefined,
        piPlanTool: selection.harness === "pi",
        // Every terminal Pi uses the project store; a new session's id is Pi's own.
        ...(selection.harness === "pi"
          ? { piSessionDirectory: conversationStoreDirectory(project.karstDirectory) }
          : {}),
        ...(exactPiSession === undefined ? {} : { piSessionPath: exactPiSession.path }),
        initialPrompt: parsed.initialPrompt,
      });
      const command =
        selection.harness === "claude"
          ? {
              ...builtCommand,
              environmentOverlay: {
                ...builtCommand.environmentOverlay,
                CLAUDE_CONFIG_DIR: claudeProfile!,
              },
            }
          : builtCommand;
      // A defaulted model is not saved (harness and reasoning are): the next launch picks the newest.
      const saved = savedProviderSelection(selection, selected.defaulted);
      if (!sameProviderSelection(remembered, saved)) {
        await dependencies.preferences.replace(project, saved);
      }
      try {
        provider = dependencies.launchProvider(command);
      } catch (error) {
        // The pinned Pi missing from the Karst install is the operator's repair.
        throw error instanceof ProviderCommandError
          ? (providerClientDiagnostic(selection.harness, error) ?? error)
          : error;
      }
      providerPid = provider.pid;
      if (providerPid !== undefined && exactPiSession !== undefined) {
        await providerSessionControl(project, dependencies.controlChannel, {
          action: "bind-child",
          ...claimInput,
          provider: "pi",
          sessionId: exactPiSession.id,
          childPid: providerPid,
        });
      } else if (providerPid !== undefined && providerSessionReservationToken !== undefined) {
        await providerSessionControl(project, dependencies.controlChannel, {
          action: "bind-transition-child",
          ...claimInput,
          token: providerSessionReservationToken,
          childPid: providerPid,
        });
      } else if (providerPid !== undefined && selection.harness === "claude") {
        await providerSessionControl(project, dependencies.controlChannel, {
          action: "bind-child",
          ...claimInput,
          provider: "claude",
          sessionId: claudeProfileClaimId!,
          childPid: providerPid,
        });
      }
      const loss = waitForServiceLoss(project, abort.signal).then(() => "lost" as const);
      const stopped = shutdown.wait.then(() => "signal" as const);
      const finished = provider.wait.then((result) =>
        Object.freeze({ kind: "provider" as const, result }),
      );
      const winner = await Promise.race([loss, stopped, finished]);
      if (winner === "signal") {
        await stopAndWait(provider);
        workflowExit = 0;
      } else if (winner === "lost") {
        await stopAndWait(provider);
        throw projectServiceRequired(project.root);
      } else {
        workflowExit = winner.result.code === 0 || winner.result.code === null ? 0 : 1;
      }
    } catch (error) {
      workflowFailure = error;
    }
    // The catch above records every failure, so this cleanup always runs next.
    abort.abort();
    shutdown?.cancel();
    // A control disconnect may precede the provider's close event. Keep the grant and its
    // session claim until the child is proven gone, even on a failed launch or signal.
    if (provider !== undefined) await stopAndWait(provider);
    if (providerSessionHeld || providerHarness === "claude") {
      const releaseFailure = await attemptIndependent(() =>
        providerSessionControl(
          project,
          dependencies.controlChannel,
          providerPid === undefined
            ? { action: "abandon-unlaunched", ...rawAttachment }
            : { action: "release-unbound-after-exit", ...rawAttachment, childPid: providerPid },
        ).then(() => undefined),
      );
      if (workflowFailure === undefined && releaseFailure !== undefined)
        workflowFailure = releaseFailure;
    }
    // Unhandled-crash residue is HRD-397; handled paths remove this launch's directory.
    const cleanupFailure = await attemptIndependent(() =>
      removeProviderConfiguration(dependencies.files, materialized),
    );
    const detachFailure = await attemptIndependent(() =>
      detachBestEffort(project, dependencies, rawAttachment),
    );
    const visible = workflowFailure ?? cleanupFailure ?? detachFailure;
    if (visible !== undefined) throw visible;
    return workflowExit ?? 1;
  } catch (error) {
    if (error instanceof ProviderCommandError) {
      const invalidSelection =
        error.reason === "unknown-harness" || error.reason === "invalid-provider-setting";
      return reportProjectError(
        invalidSelection
          ? agentProviderClientUnavailable(
              AGENT_PROVIDER_HARNESSES,
              "invalid-selection",
              error.detail,
              error,
            )
          : controlProtocolFailed("invalid-shape", error.message, error),
        dependencies,
        "connection",
      );
    }
    return reportProjectError(error, dependencies, "connection");
  }
}
