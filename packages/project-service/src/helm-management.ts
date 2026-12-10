// Browser-only Pi configuration. Secret answers travel from one admitted client directly to the
// pending Pi AuthInteraction callback; this module never publishes them to HelmState or SSE.
import { base64Of, randomToken, sha256 } from "@karst/crypto";

import type {
  SettingsCommandResultV1,
  SettingsCommandV1,
  SettingsInstructionSetsV1,
  SettingsLoginEventV2,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";

import {
  HelmConfigurationError,
  createHelmConfiguration,
  helmConfigurationPaths,
  type HelmConfiguration,
  type HelmConfigurationObservation,
  type HelmProviderPolicy,
} from "./helm-configuration.js";
import type { ProjectHelmManagementPort } from "./helm-port.js";
import {
  needsPiDefaults,
  rememberedProviderSelection,
  type AgentProviderPreferencesStore,
  type RememberedProviderSelection,
} from "./agent-provider-preferences.js";
import type { ResolvedProviderSelection } from "./agent-provider-command.js";
import { defaultPiSelection, providerLoginRequired } from "./provider-default-model.js";
import {
  isClassifierProvider,
  supportedClassifierModels,
  supportedClassifierModel,
} from "@karst/classifier/client";
import { ClassifierStoreError } from "@karst/classifier/files";
import { DEFAULT_CLASSIFIER_SETTINGS } from "@karst/classifier/settings-store";
import { createClassifierStores, type ClassifierStores } from "./classifier-stores.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { helmCommandRefused, helmSettingsFailed, classifierFileUnreadable } from "./diagnostics.js";
import type { LocatedProjectRoot } from "./project-root.js";
import { createKarstKeys, type KarstKeys } from "./karst-keys.js";
import { KARST_PROVIDER_ID } from "@karst/chat/karst-provider";

/**
 * The conversations Settings reports on and applies to. Settings are project-wide: a save updates
 * project files and marks no child; Apply re-applies them to one conversation's live child.
 */
export interface HelmManagementSession {
  /** That conversation's live child, or `stopped` without one or without an id. */
  configurationState(conversationId?: string): {
    readonly status: "stopped" | "running" | "pending-apply" | "applying" | "repair-required";
    readonly sessionId?: string;
    readonly model?: { readonly provider: string; readonly id: string };
    readonly thinkingLevel?: string;
  };
  /** Serializes project configuration writes other than logins; the signal aborts on service shutdown. */
  withConfigurationMutation<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** A committed (or possibly committed) configuration change: live children now run a stale configuration. */
  markConfigurationPending(): void;
  /** Whether some live child runs a configuration older than the saved one (a save then reports `pending-apply`). */
  anyPendingApply(): boolean;
  /** The project route changed: application chats that follow it show their new route request. */
  routesChanged(): void;
  /** Re-applies saved configuration to `conversationId`'s live child, after `precondition`. */
  applyConfiguration(
    conversationId: string,
    precondition?: () => Promise<void>,
  ): Promise<ReturnType<HelmManagementSession["configurationState"]>>;
}

interface PendingPrompt {
  readonly id: string;
  readonly options?: readonly string[];
  resolve(value: string): void;
  reject(error: Error): void;
}

interface LoginAttempt {
  readonly id: string;
  readonly clientId: string;
  readonly controller: AbortController;
  readonly events: SettingsLoginEventV2[];
  pending?: PendingPrompt;
  reader?: (event: SettingsLoginEventV2) => void;
  finished: boolean;
  /** Resolves when the attempt finishes, so a superseding start can wait for Pi to stop it. */
  readonly settled: Promise<void>;
  settle(): void;
  ordinal: number;
  /** Every value the visitor answered with, redacted from the failure message. */
  readonly answers: string[];
  timeout: ReturnType<typeof setTimeout>;
  requestSignal?: AbortSignal;
  requestAbort?: () => void;
}

const MAX_LOGIN_EVENTS = 32;
const LOGIN_READ_MS = 25_000;
/**
 * A device-code login (GitHub Copilot, ChatGPT/Codex) shows a code that stays valid for 15 minutes,
 * after a method prompt and the code request. 20 minutes covers the whole code lifetime; the old
 * 120 s cut such a login off while the visitor was still entering the code.
 */
export const LOGIN_ATTEMPT_MS = 20 * 60_000;

class ProjectSelectionUncertainError extends Error {
  constructor() {
    super(
      "Pi defaults were saved, but the project selection could not be confirmed. Refresh and review both settings before retrying.",
    );
  }
}

/** A diagnostic whose message and params are already safe to show (no key, no file content). */
function shownError(error: {
  readonly code: string;
  readonly message: string;
  readonly repair: { readonly id: string; readonly params?: unknown };
}): NonNullable<SettingsCommandResultV1["error"]> {
  return {
    code: error.code,
    message: error.message,
    repair: {
      id: error.repair.id,
      params: error.repair.params as Readonly<Record<string, string>>,
    },
  };
}

function safeError(error: unknown): NonNullable<SettingsCommandResultV1["error"]> {
  if (isProjectDiagnosticError(error) && error.code === "KST_CLASSIFIER_SETTINGS_UNREADABLE")
    return shownError(error);
  if (isProjectDiagnosticError(error))
    return {
      code: error.code,
      message:
        error.code === "KST_HELM_COMMAND_REFUSED"
          ? error.message
          : "Studio settings operation was refused.",
      repair: { id: error.repair.id },
    };
  const diagnostic =
    error instanceof HelmConfigurationError
      ? helmSettingsFailed(error.code, error.message)
      : helmSettingsFailed(
          "operation-failed",
          error instanceof ProjectSelectionUncertainError
            ? error.message
            : "Studio settings could not complete the operation.",
        );
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    repair: {
      id: diagnostic.repair.id,
      params: {
        component: "helm-settings",
        reason: error instanceof HelmConfigurationError ? error.code : "operation-failed",
      },
    },
  };
}

/** The longest failure message a login's `done` event carries (the protocol's text limit). */
const LOGIN_FAILURE_CHARS = 4096;

/**
 * Pi's error for a failed login, shown under "Login failed". It is provider status text (a state
 * mismatch, a refused token request and the provider's error body, a network failure), but a
 * provider could echo what was submitted: each answer, and each longer query value of an answer that
 * is a URL (a pasted callback's code), is replaced by `[redacted]`.
 */
function loginFailureMessage(failure: unknown, answers: readonly string[]): string | undefined {
  // The configuration layer reports an error it does not know as "operation-failed", with Pi's as the cause.
  const error =
    failure instanceof HelmConfigurationError &&
    failure.code === "operation-failed" &&
    failure.cause instanceof Error
      ? failure.cause
      : failure;
  if (!(error instanceof Error) || error.message.trim() === "") return undefined;
  const secrets = new Set<string>();
  for (const answer of answers) {
    for (const value of [answer, answer.trim()]) if (value.length >= 4) secrets.add(value);
    try {
      for (const value of new URL(answer.trim()).searchParams.values())
        if (value.length >= 8) secrets.add(value);
    } catch {
      /* not a URL */
    }
  }
  let message = error.message;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    message = message.split(secret).join("[redacted]");
  return message.length > LOGIN_FAILURE_CHARS
    ? `${message.slice(0, LOGIN_FAILURE_CHARS - 1)}…`
    : message;
}

function loginRefusal(): {
  readonly revision: 1;
  readonly ok: false;
  readonly error: ReturnType<typeof safeError>;
} {
  return {
    revision: 1,
    ok: false,
    error: safeError(
      helmCommandRefused("malformed", "settings", "login prompt is no longer current"),
    ),
  };
}

function loginEvent(attempt: LoginAttempt, event: SettingsLoginEventV2): void {
  if (attempt.reader !== undefined) {
    const reader = attempt.reader;
    attempt.reader = undefined;
    reader(event);
    return;
  }
  if (attempt.events.length >= MAX_LOGIN_EVENTS) {
    attempt.controller.abort();
    return;
  }
  attempt.events.push(event);
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function generation(value: unknown): string {
  return base64Of(sha256(JSON.stringify(value)), true).slice(0, 24);
}

/**
 * One service incarnation, project-wide settings, at most one active private login attempt.
 * A login does not hold the configuration lock while it waits for the visitor: its credential write
 * re-checks the provider entry under Pi's auth file lock (guardPiCredentialWrite), so a concurrent
 * change is refused, not overwritten.
 */
export function createHelmManagement(input: {
  readonly session: HelmManagementSession;
  readonly project: LocatedProjectRoot;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly preferences: AgentProviderPreferencesStore;
  readonly configuration?: HelmConfiguration;
  readonly policy?: HelmProviderPolicy;
  /** The host's replay route: Settings lists `karst-replay`'s model while a replay is served. */
  readonly replayBaseUrl?: string;
  /** Whether a replay is served now (`HelmLaunchDependencies.replayServed`). */
  readonly replayServed?: () => boolean;
  /** Route and classifier settings and the classifier; defaults to the native locations. */
  readonly classifier?: ClassifierStores;
  /** What the launch reply offers a new chat. */
  readonly instructionSets: SettingsInstructionSetsV1;
  /** `GET /api/v1/key`'s transport for Karst keys; the platform's fetch by default. */
  readonly karstKeyFetch?: typeof globalThis.fetch;
}): ProjectHelmManagementPort & {
  close(): void;
  /** The saved Karst keys of this Pi profile; a failed turn's key switch uses them too. */
  readonly karstKeys: KarstKeys;
  /** The Pi selection a start uses: the saved launch preference, else `defaultPiSelection`; reads Pi only for the latter. */
  launchSelection(): Promise<ResolvedProviderSelection>;
} {
  const configuration =
    input.configuration ??
    createHelmConfiguration({
      projectRoot: input.project.root,
      env: input.env,
      ...(input.policy === undefined ? {} : { policy: input.policy }),
      ...(input.replayBaseUrl === undefined ? {} : { replayBaseUrl: input.replayBaseUrl }),
      ...(input.replayServed === undefined ? {} : { replayServed: input.replayServed }),
    });
  const classifier = input.classifier ?? createClassifierStores(input.project, input.env);
  const piPaths = helmConfigurationPaths(input.project.root, input.env);
  // The running Karst key operation's hook for a credential write; configuration mutations, which
  // every such operation runs in, run one at a time.
  let karstWritten: (() => void) | undefined;
  const karstStore = createKarstKeys({
    agentDir: piPaths.agentDir,
    authPath: piPaths.authPath,
    configuration,
    ...(input.karstKeyFetch === undefined ? {} : { fetch: input.karstKeyFetch }),
    credentialWritten: () => karstWritten?.(),
  });
  /** Runs a Karst key operation as a configuration mutation; told of each credential write. */
  const karstOperation = async <T>(
    operation: () => Promise<T>,
    onWrite: () => void,
  ): Promise<T> => {
    karstWritten = onWrite;
    try {
      return await operation();
    } finally {
      karstWritten = undefined;
    }
  };
  /**
   * A Karst key operation outside a settings save (a read, a turn's switch), as a configuration
   * mutation. A credential write marks no conversation pending: Pi reads `auth.json` for each
   * request, so a running conversation takes the new key without Apply.
   */
  const karstMutation = <T>(
    operation: (signal: AbortSignal) => Promise<T>,
    onWrite: () => void = () => undefined,
  ): Promise<T> =>
    input.session.withConfigurationMutation((signal) =>
      karstOperation(() => operation(signal), onWrite),
    );
  const karstKeys: KarstKeys = {
    list: (signal) => karstMutation((mutation) => karstStore.list(either(signal, mutation))),
    add: (key, signal) =>
      karstMutation((mutation) => karstStore.add(key, either(signal, mutation))),
    remove: (id, signal) =>
      karstMutation((mutation) => karstStore.remove(id, either(signal, mutation))),
    switches: () => karstStore.switches(),
    switchFromActive: (since, signal) =>
      karstMutation((mutation) => karstStore.switchFromActive(since, either(signal, mutation))),
  };
  let attempt: LoginAttempt | undefined;
  let closed = false;

  const observation = async (
    conversationId?: string,
  ): Promise<{
    readonly snapshot: SettingsSnapshotV1;
    readonly source: HelmConfigurationObservation;
  }> => {
    const source = await configuration.observe();
    const projectSelection = await input.preferences.read(input.project);
    const launchSelection = rememberedProviderSelection(
      { harness: "pi" },
      projectSelection,
      defaultPiSelection(source),
    );
    const running = input.session.configurationState(conversationId);
    // Only a malformed or unreadable route.json or classifier.json is reported inside its block; it never fails Settings.
    const owned = <T>(value: T) => ({ ok: true as const, value });
    const unreadable = (error: unknown) => {
      if (error instanceof ClassifierStoreError) return { ok: false as const };
      throw error;
    };
    const routeSettings = await classifier.routes.read().then(owned, unreadable);
    const classifierSettings = await classifier.settings.read().then(owned, unreadable);
    const classifierValues = classifierSettings.ok
      ? classifierSettings.value
      : DEFAULT_CLASSIFIER_SETTINGS;
    const piModels = await classifier.models();
    const classifierModels = await supportedClassifierModels(piModels);
    // Settings above already read Pi's credentials; a failure here is reported as unknown, not thrown.
    const classifierCredential = !classifierSettings.ok
      ? ("unknown" as const)
      : await piModels.checkAuth(classifierValues.provider).then(
          (auth) => (auth !== undefined ? ("configured" as const) : ("none" as const)),
          () => "unknown" as const,
        );
    // Pi's catalog lists agent (chat) models; classifier models are the supported ones it lists.
    const agentProviders = new Set(source.models.map((model) => model.provider));
    const classifierProviders = new Set<string>(classifierModels.map((model) => model.provider));
    const defaults = source.defaultModel.global;
    const effectiveDefaults = source.defaultModel.effective;
    const providers = source.providers.map((provider) => ({
      id: provider.id,
      label: provider.name,
      methods: provider.login.map((method) =>
        method === "api_key" ? ("api-key" as const) : ("oauth" as const),
      ),
      credential:
        provider.savedCredential !== null
          ? ("saved" as const)
          : provider.configured
            ? ("ambient" as const)
            : ("none" as const),
      kinds: [
        ...(agentProviders.has(provider.id) ? ["agent" as const] : []),
        ...(classifierProviders.has(provider.id) ? ["classifier" as const] : []),
      ],
    }));
    // Only providers with a credential can run a model; Pi's full catalogue exceeds the reply bound.
    const credentialed = new Set(
      providers.filter((provider) => provider.credential !== "none").map((provider) => provider.id),
    );
    const configurationData = {
      providers,
      models: source.models
        .filter((model) => credentialed.has(model.provider))
        .map((model) => ({
          provider: model.provider,
          id: model.id,
          name: model.name,
          thinkingLevels: model.thinkingLevels,
        })),
      defaults: {
        ...(defaults === null ? {} : { provider: defaults.provider, modelId: defaults.modelId }),
        ...(source.thinkingLevel.global === null
          ? {}
          : { thinkingLevel: source.thinkingLevel.global }),
      },
      effectiveDefaults: {
        ...(effectiveDefaults === null
          ? {}
          : { provider: effectiveDefaults.provider, modelId: effectiveDefaults.modelId }),
        ...(source.thinkingLevel.effective === null
          ? {}
          : { thinkingLevel: source.thinkingLevel.effective }),
      },
      launchSelection: { model: launchSelection.model, reasoning: launchSelection.reasoning },
      // A saved preference without a model names no project model.
      projectSelection:
        projectSelection?.model === undefined
          ? null
          : { model: projectSelection.model, reasoning: projectSelection.reasoning },
      overrides: {
        defaultModel: source.defaultModel.project !== null,
        thinking: source.thinkingLevel.project !== null,
      },
      route: {
        settings: routeSettings.ok ? ("ok" as const) : ("unreadable" as const),
        requested: routeSettings.ok ? routeSettings.value.route : null,
        ...(routeSettings.ok ? {} : { code: "KST_CLASSIFIER_SETTINGS_UNREADABLE" as const }),
      },
      classifier: {
        settings: classifierSettings.ok ? ("ok" as const) : ("unreadable" as const),
        provider: classifierValues.provider,
        model: classifierValues.model,
        models: classifierModels,
        helpers: classifierValues.helpers,
        spellCheck: classifierValues.spellCheck,
        nextSteps: classifierValues.nextSteps,
        chatTitles: classifierValues.chatTitles,
        credential: classifierCredential,
        ...(classifierSettings.ok ? {} : { code: "KST_CLASSIFIER_SETTINGS_UNREADABLE" as const }),
      },
    };
    // The generation covers project configuration only: a write names no conversation, so the
    // conversation a read described cannot make it stale.
    const snapshotData = {
      ...configurationData,
      running: {
        status: running.status,
        ...(running.sessionId === undefined ? {} : { sessionId: running.sessionId }),
        ...(running.model === undefined
          ? {}
          : { provider: running.model.provider, modelId: running.model.id }),
        ...(running.thinkingLevel === undefined ? {} : { thinkingLevel: running.thinkingLevel }),
      },
    };
    return {
      source,
      snapshot: { revision: 1, generation: generation(configurationData), ...snapshotData },
    };
  };

  const finishLogin = (
    active: LoginAttempt,
    outcome: "saved" | "cancelled" | "failed" | "unknown",
    message?: string,
  ): void => {
    if (active.finished) return;
    active.finished = true;
    active.settle();
    clearTimeout(active.timeout);
    if (active.requestAbort !== undefined)
      active.requestSignal?.removeEventListener("abort", active.requestAbort);
    active.pending?.reject(new Error("login ended"));
    active.pending = undefined;
    loginEvent(active, {
      revision: 2,
      attemptId: active.id,
      kind: "done",
      outcome,
      ...(message === undefined ? {} : { message }),
    });
  };

  const startLogin = async (
    clientId: string,
    command: Extract<SettingsCommandV1, { readonly op: "start-login" }>,
    requestSignal?: AbortSignal,
  ): Promise<string> => {
    // Pi's generic key login would save a key unchecked and unlisted: a Karst key comes in only
    // through `add-karst-key`, which checks it and keeps the list.
    if (command.provider === KARST_PROVIDER_ID) throw new HelmConfigurationError("karst-key-login");
    if (
      command.expectedGeneration !== undefined &&
      (await observation()).snapshot.generation !== command.expectedGeneration
    ) {
      throw helmCommandRefused(
        "context-stale",
        "settings",
        "configuration changed; refresh before login",
      );
    }
    // A new start replaces a pending attempt from any client: the visitor has abandoned it, and Pi
    // stops a login promptly on abort. Of several concurrent starts, the last one stays.
    while (attempt !== undefined && !attempt.finished) {
      attempt.controller.abort();
      await attempt.settled;
    }
    if (closed) throw helmCommandRefused("transition-busy", "settings", "helm service is closing");
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const active: LoginAttempt = {
      id: randomToken(12, "base64url"),
      clientId,
      controller: new AbortController(),
      events: [],
      finished: false,
      settled,
      settle,
      ordinal: 0,
      answers: [],
      timeout: setTimeout(() => active.controller.abort(), LOGIN_ATTEMPT_MS),
    };
    active.timeout.unref?.();
    if (requestSignal !== undefined) {
      active.requestSignal = requestSignal;
      active.requestAbort = () => active.controller.abort();
      if (requestSignal.aborted) active.controller.abort();
      else requestSignal.addEventListener("abort", active.requestAbort, { once: true });
    }
    attempt = active;
    const signal = active.controller.signal;
    void (async () => {
      try {
        await configuration.login(
          command.provider,
          command.loginType === "api-key" ? "api_key" : "oauth",
          {
            signal,
            notify(event) {
              if (active.finished || signal.aborted) return;
              if (event.type === "auth_url") {
                loginEvent(active, {
                  revision: 2,
                  attemptId: active.id,
                  kind: "notify",
                  message: "Open the provider sign-in page.",
                  ...(safeUrl(event.url) === undefined ? {} : { url: safeUrl(event.url) }),
                });
              } else if (event.type === "device_code") {
                loginEvent(active, {
                  revision: 2,
                  attemptId: active.id,
                  kind: "notify",
                  message: "Enter the device code at the provider page.",
                  code: event.userCode,
                  ...(safeUrl(event.verificationUri) === undefined
                    ? {}
                    : { url: safeUrl(event.verificationUri) }),
                });
              } else
                loginEvent(active, {
                  revision: 2,
                  attemptId: active.id,
                  kind: "notify",
                  message:
                    event.type === "progress"
                      ? "Provider sign-in is in progress."
                      : "Provider sign-in needs your attention.",
                });
            },
            prompt(prompt) {
              if (signal.aborted) return Promise.reject(new Error("login cancelled"));
              const promptId = `${active.id}:${String(++active.ordinal)}`;
              // A select carries Pi's ids and labels; the answer must be one of the ids.
              const options =
                prompt.type === "select"
                  ? prompt.options.map(({ id, label }) => ({ id, label }))
                  : undefined;
              const next = new Promise<string>((resolve, reject) => {
                active.pending = {
                  id: promptId,
                  ...(options === undefined ? {} : { options: options.map(({ id }) => id) }),
                  resolve,
                  reject,
                };
              });
              loginEvent(active, {
                revision: 2,
                attemptId: active.id,
                kind: "prompt",
                promptId,
                promptType: prompt.type === "manual_code" ? "manual-code" : prompt.type,
                message: prompt.message,
                ...(options === undefined ? {} : { options }),
              });
              const abort = (): void => {
                if (active.pending?.id !== promptId) return;
                const pending = active.pending;
                active.pending = undefined;
                pending.reject(new Error("login prompt cancelled"));
              };
              signal.addEventListener("abort", abort, { once: true });
              prompt.signal?.addEventListener("abort", abort, { once: true });
              return next.finally(() => {
                signal.removeEventListener("abort", abort);
                prompt.signal?.removeEventListener("abort", abort);
              });
            },
          },
        );
        input.session.markConfigurationPending();
        finishLogin(active, "saved");
      } catch (error) {
        const committed = error instanceof HelmConfigurationError && error.committed;
        if (committed) {
          input.session.markConfigurationPending();
          await configuration.observe().catch(() => undefined);
        }
        const outcome = committed ? "unknown" : signal.aborted ? "cancelled" : "failed";
        finishLogin(
          active,
          outcome,
          outcome === "failed" ? loginFailureMessage(error, active.answers) : undefined,
        );
      }
    })();
    return active.id;
  };

  const result = (
    command: SettingsCommandV1,
    status: SettingsCommandResultV1["status"],
    ok = true,
    error?: ReturnType<typeof safeError>,
  ): SettingsCommandResultV1 => ({
    revision: 1,
    id: command.id,
    ok,
    status,
    ...(error === undefined ? {} : { error }),
  });

  // `observed` is one Pi configuration read, or null when it failed: a launch then takes the fixed
  // default and Pi reports the problem, and no login step shows.
  const selectionFrom = (
    remembered: RememberedProviderSelection | null,
    observed: HelmConfigurationObservation | null,
  ): ResolvedProviderSelection =>
    rememberedProviderSelection(
      { harness: "pi" },
      remembered,
      observed === null ? undefined : defaultPiSelection(observed),
    );
  const observeOrNull = () =>
    configuration.observe().then(
      (observed) => observed,
      () => null,
    );
  // A start reads Pi only when no saved preference names the model.
  const launchSelection = async (): Promise<ResolvedProviderSelection> => {
    const remembered = await input.preferences.read(input.project);
    return selectionFrom(
      remembered,
      needsPiDefaults({ harness: "pi" }, remembered) ? await observeOrNull() : null,
    );
  };

  return {
    launchSelection,
    karstKeys,
    async settingsSnapshot(_clientId, conversationId) {
      return (await observation(conversationId)).snapshot;
    },
    async settingsLaunch() {
      // One Pi read serves the default and the login step, which every Helm mount needs.
      const [remembered, observed] = await Promise.all([
        input.preferences.read(input.project),
        observeOrNull(),
      ]);
      const { model, reasoning } = selectionFrom(remembered, observed);
      const route = await classifier.routes.read().then(
        (settings) => settings.route ?? "agent",
        () => null,
      );
      // The saved classifier model, while a classifier provider has a credential: the composer's
      // pill names it on a classifier-only chat without reading Pi's catalogue.
      const classifierConfigured =
        observed?.providers.some(
          (provider) =>
            isClassifierProvider(provider.id) &&
            (provider.savedCredential !== null || provider.configured),
        ) === true;
      const classifierModel = classifierConfigured
        ? await classifier.settings.read().then(
            (settings) => ({ provider: settings.provider, model: settings.model }),
            () => null,
          )
        : null;
      return {
        revision: 1,
        launchSelection: { model, reasoning },
        ...(observed !== null && providerLoginRequired(observed)
          ? { loginRequired: true as const }
          : {}),
        route,
        classifier: classifierModel,
        instructionSets: input.instructionSets,
      };
    },
    async settingsCommand(clientId, command, signal) {
      let operationStarted = false;
      // A Karst key's credential needs no Apply (`karstMutation`).
      const karstOp =
        command.op === "karst-keys" ||
        command.op === "add-karst-key" ||
        command.op === "remove-karst-key";
      // The Karst key list an add or a remove left.
      let listed: Awaited<ReturnType<KarstKeys["list"]>> | undefined;
      try {
        if (command.op === "cancel-login") {
          if (
            attempt?.id !== command.attemptId ||
            attempt.clientId !== clientId ||
            attempt.finished
          )
            throw helmCommandRefused("malformed", "settings", "login attempt is no longer current");
          attempt.controller.abort();
          return result(command, "cancelled", true);
        }
        if (command.op === "start-login") {
          const id = await startLogin(clientId, command, signal);
          return { ...result(command, "pending-login"), attemptId: id };
        }
        if (command.op === "karst-keys") {
          const rows = await karstMutation(
            (mutation) => karstStore.list(either(signal, mutation)),
            () => {
              operationStarted = true;
            },
          );
          return { ...result(command, "saved"), karstKeys: rows };
        }
        if (command.op === "save-route" || command.op === "save-classifier") {
          // Host-owned files, not Pi configuration: nothing to apply to the running conversation.
          if (
            command.expectedGeneration !== undefined &&
            (await observation()).snapshot.generation !== command.expectedGeneration
          ) {
            throw helmCommandRefused(
              "context-stale",
              "settings",
              "configuration changed; refresh before saving",
            );
          }
          // An unreadable file is never overwritten: route.json holds the session routes.
          const kept = (file: "route" | "settings") => (error: unknown) => {
            throw error instanceof ClassifierStoreError &&
              (error.reason === "malformed" || error.reason === "not-a-regular-file")
              ? classifierFileUnreadable(file)
              : error;
          };
          if (command.op === "save-route") {
            await classifier.routes
              .update((current) => ({ ...current, route: command.route }))
              .catch(kept("route"));
            input.session.routesChanged();
          } else {
            if (supportedClassifierModel(command.provider, command.model) === undefined)
              throw helmCommandRefused(
                "malformed",
                "settings",
                "the classifier model is not supported",
              );
            await classifier.settings
              .update(() => ({
                provider: command.provider,
                model: command.model,
                helpers: command.helpers,
                spellCheck: command.spellCheck,
                nextSteps: command.nextSteps,
                chatTitles: command.chatTitles,
              }))
              .catch(kept("settings"));
          }
          return result(command, "saved");
        }
        if (command.op === "apply") {
          const state = await input.session.applyConfiguration(command.conversationId, async () => {
            if (
              command.expectedGeneration === undefined ||
              (await observation()).snapshot.generation !== command.expectedGeneration
            ) {
              throw helmCommandRefused(
                "context-stale",
                "settings",
                "configuration changed; refresh before applying",
              );
            }
          });
          return result(command, state.status === "running" ? "applied" : "saved");
        }
        await input.session.withConfigurationMutation(async (mutationSignal) => {
          const observed = await observation();
          if (
            command.expectedGeneration !== undefined &&
            observed.snapshot.generation !== command.expectedGeneration
          ) {
            throw helmCommandRefused(
              "context-stale",
              "settings",
              "configuration changed; refresh before saving",
            );
          }
          try {
            if (command.op === "logout") {
              operationStarted = true;
              await configuration.logout(command.provider, mutationSignal);
            } else if (command.op === "add-karst-key" || command.op === "remove-karst-key") {
              // The check reads no credential; only a write of `auth.json` makes the outcome uncertain.
              listed = await karstOperation(
                () =>
                  command.op === "add-karst-key"
                    ? karstStore.add(command.key, mutationSignal)
                    : karstStore.remove(command.keyId, mutationSignal),
                () => {
                  operationStarted = true;
                },
              );
            } else if (command.op === "save-defaults") {
              operationStarted = true;
              await configuration.saveDefaults(
                {
                  provider: command.provider!,
                  modelId: command.modelId!,
                  ...(command.thinkingLevel === undefined
                    ? {}
                    : {
                        thinkingLevel: command.thinkingLevel as
                          | "off"
                          | "minimal"
                          | "low"
                          | "medium"
                          | "high"
                          | "xhigh"
                          | "max",
                      }),
                },
                {
                  model: observed.source.defaultModel.global,
                  thinking: observed.source.thinkingLevel.global,
                },
              );
              // Explicit browser selection must also change the project-local launch owner. A
              // global Pi default alone is masked by Karst's launch flags.
              try {
                const remembered = await input.preferences.read(input.project);
                const selection = rememberedProviderSelection(
                  {
                    harness: "pi",
                    model: `${command.provider}/${command.modelId}`,
                    ...(command.thinkingLevel === undefined
                      ? {}
                      : { reasoning: command.thinkingLevel }),
                  },
                  remembered,
                );
                await input.preferences.replace(input.project, selection);
              } catch {
                throw new ProjectSelectionUncertainError();
              }
            }
          } catch (error) {
            if (
              !karstOp &&
              operationStarted &&
              !(error instanceof HelmConfigurationError && !error.committed)
            )
              input.session.markConfigurationPending();
            throw error;
          }
          if (!karstOp) input.session.markConfigurationPending();
        });
        return {
          ...result(command, input.session.anyPendingApply() ? "pending-apply" : "saved"),
          ...(listed === undefined ? {} : { karstKeys: listed }),
        };
      } catch (error) {
        const uncertain =
          operationStarted && !(error instanceof HelmConfigurationError && !error.committed);
        if (uncertain || (error instanceof HelmConfigurationError && error.committed)) {
          if (!karstOp) input.session.markConfigurationPending();
          await configuration.observe().catch(() => undefined);
        }
        return result(
          command,
          uncertain || (error instanceof HelmConfigurationError && error.committed)
            ? "unknown"
            : "refused",
          false,
          safeError(error),
        );
      }
    },
    async settingsLoginEvent(clientId, attemptId, signal) {
      const active = attempt;
      if (active === undefined || active.id !== attemptId || active.clientId !== clientId)
        throw helmCommandRefused("malformed", "settings", "login attempt is no longer current");
      const queued = active.events.shift();
      if (queued !== undefined) {
        if (queued.kind === "done" && attempt === active) attempt = undefined;
        return queued;
      }
      if (active.reader !== undefined)
        throw helmCommandRefused("transition-busy", "settings", "a login read is already pending");
      if (signal.aborted) {
        active.controller.abort();
        throw helmCommandRefused("malformed", "settings", "login read was cancelled");
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const received = await new Promise<SettingsLoginEventV2>((resolve) => {
        const finish = (event: SettingsLoginEventV2): void => {
          if (timer !== undefined) clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          if (active.reader === finish) active.reader = undefined;
          resolve(event);
        };
        const abort = (): void => {
          active.controller.abort();
          finish({ revision: 2, attemptId, kind: "done", outcome: "cancelled" });
        };
        active.reader = finish;
        signal.addEventListener("abort", abort, { once: true });
        timer = setTimeout(
          () => finish({ revision: 2, attemptId, kind: "waiting" }),
          LOGIN_READ_MS,
        );
      });
      if (received.kind === "done" && attempt === active) attempt = undefined;
      return received;
    },
    async settingsLoginAnswer(clientId, answer) {
      const active = attempt;
      if (
        active === undefined ||
        active.id !== answer.attemptId ||
        active.clientId !== clientId ||
        active.finished ||
        active.pending?.id !== answer.promptId
      )
        return loginRefusal();
      const pending = active.pending;
      if (
        answer.cancelled !== true &&
        (answer.value === undefined ||
          (pending.options !== undefined && !pending.options.includes(answer.value)))
      )
        return loginRefusal();
      active.pending = undefined;
      if (answer.cancelled === true) pending.reject(new Error("login prompt cancelled"));
      else {
        active.answers.push(answer.value!);
        pending.resolve(answer.value!);
      }
      return { revision: 1, ok: true };
    },
    close() {
      closed = true;
      attempt?.controller.abort();
      if (attempt !== undefined) clearTimeout(attempt.timeout);
      if (attempt?.requestAbort !== undefined)
        attempt.requestSignal?.removeEventListener("abort", attempt.requestAbort);
      attempt = undefined;
    },
  };
}

/** Aborts when either signal does; `signal` absent, the mutation's alone. */
function either(signal: AbortSignal | undefined, mutation: AbortSignal): AbortSignal {
  return signal === undefined ? mutation : AbortSignal.any([signal, mutation]);
}
