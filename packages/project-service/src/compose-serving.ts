/**
 * Serving's half of the project service: the browser listener and its gateway, auth, the control channel, Helm with its
 * classifier controller, and serving's copies of authoring state. It reaches authoring only through
 * `runtime-boundary.ts`; `composeAuthoring` (`runtime.ts`) drives its steps in startup order.
 */
import { join, relative } from "node:path";
import type { ProjectAccounts } from "@karst/auth";
import { projectShellAssetsFromData } from "@karst/browser-shell/project-shell-assets";
import { nodeHttpEndpoints, nodeOwnedDirectory } from "@karst/os/node";
import { createProjectActivityBus, type ProjectActivityBus } from "./activity.js";
import { appDetachedV1 } from "./app-request-result.js";
import { controlThrough } from "./author-routes.js";
import {
  projectClassifierStores,
  createBrowserHelmLaunch,
  startReplayListener,
} from "./browser-helm-launch.js";
import {
  createProjectReplaySlot,
  openProjectReplay,
  type ReplayAppInvoke,
  type ProjectReplaySlot,
} from "./replay-route.js";
import { BrowserPGliteInfrastructure } from "./browser-pglite-infrastructure.js";
import { BrowserSqliteInfrastructure } from "./browser-sqlite-infrastructure.js";
import { serveDatabaseStoreV1 } from "./browser-store-port.js";
import { createServingClassifierV1, type ClassifierStores } from "./classifier-stores.js";
import { createProjectClassifierController } from "@karst/classifier/controller";
import { createSpellChecker } from "@karst/classifier/spelling";
import { servedCatalogComponents } from "./catalog-components.js";
import { startControlServer, type RunningControlServer } from "./control-server.js";
import { ConversationIndex } from "./conversation-store.js";
import { programChatProjectSourceForConfiguration } from "./definition.js";
import {
  partialPreviewFenceForConfiguration,
  runtimeTrackingForConfiguration,
  ssrForConfiguration,
} from "./definition.js";
import { createHelmMirror } from "./helm-mirror.js";
import {
  HELM_RUN_MARKERS_FILE,
  HELM_RUN_QUEUES_FOLDER,
  openHelmRunMarkers,
  type HelmRunMarkers,
} from "./helm-run-marker.js";
import { HelmSessionSet, type HelmQuestionsPort } from "./helm-session.js";
import { controlDependenciesOf, nodeProjectRootFileSystem } from "./node-adapters.js";
import {
  loadProjectRouteGate,
  projectAuthStatement,
  projectUserAssertionSigner,
  startProjectAuth,
} from "./project-auth-start.js";
import {
  createLocalProcessProjectBrowserApplicationAuthority,
  createProjectBrowserGateway,
  startProjectBrowserService,
  type ProjectBrowserApplicationAuthority,
  type ProjectBrowserGateway,
  type ProjectGatewayAuth,
  type RunningProjectBrowserService,
} from "./project-browser-service.js";
import { PROJECT_BROWSER_DEFAULT_PORT } from "./project-endpoints.js";
import { createProjectLogs } from "./project-logs-route.js";
import { createProjectStatus, projectConversations } from "./project-status-route.js";
import { recordedStarterTitleReader, unopenedStarter } from "./project-starter.js";
import { EMPTY_PAGE_STARTER } from "@karst/catalog/starters";
import { noProviderCredentialSource } from "./helm-configuration.js";
import {
  createProjectReplayLoad,
  environmentHoldsRestartOnlyName,
  type ReplayResetPortV1,
} from "./replay-load.js";
import { createServingExclusion } from "./serving-exclusion.js";
import { browserDatabaseKindRetention, nativeDatabaseKindRetention } from "./database-retention.js";
import { createProjectResourcesSampler, type ResourceThreadV1 } from "./project-resources.js";
import { piWorkerThread } from "./pi-worker-host.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import { createProgramOwnersMirror, programOwnersUnknown } from "./program-owners-mirror.js";
import type { ProjectControlProviderSessionResult } from "./control-protocol.js";
import { providerSessionInUse, providerSessionSelectionRefused } from "./diagnostics.js";
import {
  openProviderSessionClaims,
  PROVIDER_CLAIMS_SET_ASIDE_RISK,
  PROVIDER_SESSION_CLAIMS_FILE,
  ProviderSessionClaimError,
  type ProviderSessionClaims,
} from "./provider-session-claims.js";
import type { ProjectLifecycleSupervisorV1 } from "./project-lifecycle-routes.js";
import type { ProjectRuntimeDependencies } from "./runtime.js";
import type {
  AuthoringPortsV1,
  HelmAuthoringPortsV1,
  ProviderClaimOperationV1,
  ServingListeningV1,
  ServingPortsV1,
} from "./runtime-boundary.js";
import {
  moveWorkingStateAside,
  openWorkingState,
  workingStateSetAsideNote,
  type WorkingStateSetAside,
} from "./working-state.js";

/**
 * The runtime dependencies serving reads: configuration, platform and `karst start`'s supervisor,
 * which stays on the main thread. Not authoring's (`authorities`, `openedHistory`, `activity`,
 * `exporter`).
 */
export type ServingDependenciesV1 = Pick<
  ProjectRuntimeDependencies,
  | "agentCompositionMaterial"
  | "browserAdvertisedOrigin"
  | "browserHost"
  | "browserPageOrigin"
  | "browserPort"
  | "browserProfile"
  | "classifierClient"
  | "clientGraceMs"
  | "control"
  | "helmLaunch"
  | "localProcessReadinessTimeoutMs"
  | "projectLifecycle"
  | "writeTerminal"
>;

/** Serving's input besides authoring's ports. */
export interface ServingInputV1 {
  readonly project: ValidatedProjectRoot;
  readonly dependencies: ServingDependenciesV1;
  /** The environment file each launch reads and auth reads its secret from. */
  readonly environmentPath: string;
  readonly authoring: AuthoringPortsV1;
  /** The authoring Worker, in `worker` boundary mode: Helm's Resources tab reads it from here. */
  readonly authoringThread?: () => ResourceThreadV1 | undefined;
}

/** The native service's replay (D18): what its Helm launch carries, and the listener behind it. */
export interface NativeReplay {
  readonly launch: { readonly replayBaseUrl?: string };
  close(): Promise<void>;
}

/**
 * The native service's replay route: its own `127.0.0.1` listener over the slot and the launch's
 * `replayBaseUrl`, only when the start found a replay file (`openProjectReplay`); without one,
 * no listener and no base URL, so no `karst-replay`.
 */
export async function startNativeReplay(
  slot: ProjectReplaySlot,
  options: Parameters<typeof startReplayListener>[1] = {},
): Promise<NativeReplay> {
  if (slot.opened() === undefined) return { launch: {}, close: async () => undefined };
  const listener = await startReplayListener(slot, options);
  return { launch: { replayBaseUrl: listener.baseUrl }, close: () => listener.close() };
}

/**
 * Whether the project holds an app account, which an in-place replay load refuses (`accounts`):
 * an answer other than the state cannot tell there is none.
 */
export async function holdsAppAccount(accounts: Pick<ProjectAccounts, "read">): Promise<boolean> {
  const read = await accounts.read();
  return read.kind !== "done" || read.state.accounts.length > 0;
}

/**
 * Joins the authoring event port at once (Helm's copy, the program owner copy, question actions,
 * activity and created-program changes), so it holds every event authoring posts from here.
 */
export function composeServing(input: ServingInputV1): ServingPortsV1 {
  const { project, dependencies, authoring } = input;
  const supervisor = dependencies.projectLifecycle;
  const browserProfile = dependencies.browserProfile;
  const browserPort = dependencies.browserPort ?? PROJECT_BROWSER_DEFAULT_PORT;
  /** `listen` received the user assertion key. */
  let authEnabled = false;
  const helmMirror = createHelmMirror(authoring.events);
  const programOwners = createProgramOwnersMirror(authoring.events);
  /** Activity as serving hears it: posted by authoring, emitted back to it. */
  const heard = createProjectActivityBus();
  const activity: ProjectActivityBus = Object.freeze({
    emit: authoring.emitActivity,
    subscribe: heard.subscribe,
  });
  const createdProgramListeners = new Set<() => void>();
  let helm: HelmSessionSet | undefined;
  const stopEvents = authoring.events.subscribe((event) => {
    if (event.kind === "activity") heard.emit(event.event);
    else if (event.kind === "program-question")
      helm?.questionAction(event.change.question, event.change.action);
    else if (event.kind === "created-programs")
      for (const listener of [...createdProgramListeners]) {
        try {
          listener();
        } catch {
          /* A listener cannot affect the create or the end. */
        }
      }
  });
  /** Serving's read of the owner copy, with auth enabled. */
  const programOwner = (programId: string): string | null => {
    if (!programOwners.ownersKnown()) throw programOwnersUnknown();
    return programOwners.ownerOf(programId);
  };
  let gateway: ProjectBrowserGateway | undefined;
  let browser: RunningProjectBrowserService | undefined;
  let closeAuth: (() => void) | undefined;
  let listening: ServingListeningV1 | undefined;
  /** Helm's provider-session claims and conversation index: serving's, opened at `listen`. */
  let helmStores:
    | { readonly claims: ProviderSessionClaims; readonly conversations: ConversationIndex }
    | undefined;
  let runMarkers: HelmRunMarkers | undefined;
  let browserHelm: Awaited<ReturnType<typeof createBrowserHelmLaunch>> | undefined;
  /** The replay served: the start's file, opened at `listen`, until a load replaces it. */
  let replay: ProjectReplaySlot | undefined;
  /** The native service's replay route (D18); karstbox serves it on the model bridge. */
  let replayListener: NativeReplay | undefined;
  /** Authoring's half of karstbox's in-place replay load, from `startHelm`. */
  let replayReset: ReplayResetPortV1 | undefined;
  let classifierStores: ClassifierStores | undefined;
  const stores = (): ClassifierStores =>
    (classifierStores ??= projectClassifierStores(
      project,
      dependencies.helmLaunch,
      browserProfile,
    ));
  // One client for the controller's turns and authoring's `resolve_target` requests: every
  // classifier wire-log and settings write is serving's, in one queue per path.
  const classifier = createServingClassifierV1({
    stores,
    ...(dependencies.classifierClient === undefined
      ? {}
      : { client: dependencies.classifierClient }),
  });
  // The controller's spell check: its dictionary's Worker starts on the first check and ends with Helm.
  const spelling = createSpellChecker();
  // A browser project's database store is serving's, so a page's read never waits on authoring.
  const databaseKind = project.configuration.data.database.kind;
  const storeOptions = {
    project,
    ...(dependencies.localProcessReadinessTimeoutMs === undefined
      ? {}
      : { readinessTimeoutMs: dependencies.localProcessReadinessTimeoutMs }),
  };
  const databaseStore =
    browserProfile === undefined || (databaseKind !== "sqlite" && databaseKind !== "pglite")
      ? undefined
      : serveDatabaseStoreV1(
          databaseKind === "sqlite"
            ? new BrowserSqliteInfrastructure(storeOptions)
            : new BrowserPGliteInfrastructure(storeOptions),
        );
  let controlPublication: Promise<RunningControlServer> | undefined;
  let helmClosed = false;
  let browserHelmClosed = false;
  let controlClosed = false;
  let listenerClosed = false;
  let authClosed = false;

  return Object.freeze<ServingPortsV1>({
    attachmentPageStatus: async (programId, selectionId) =>
      (await gateway?.attachmentPageStatus(programId, selectionId)) ??
      Object.freeze({ status: "unknown" as const }),
    askPreview: async (call, question) => helm?.askPreview(call, question) ?? false,
    resolvePreview: (call, questionId) => helm?.resolvePreview(call, questionId),
    previewTypeErrors: (call, count) => helm?.previewTypeErrors(call, count),
    conversationForAttachment: async (attachmentId) =>
      helm?.conversationForAttachment(attachmentId),
    readPageContext: async (attachmentId, snapshotId) =>
      helm?.readPageContext(attachmentId, snapshotId),
    attachmentFiles: async (attachmentId) =>
      helm?.attachmentFiles(attachmentId) ?? { kind: "read", files: [] },
    attachmentBytes: async (attachmentId, id) =>
      helm?.attachmentBytes(attachmentId, id) ?? { kind: "no-conversation" },
    renderEvidence: async (attachmentId, request, signal) =>
      helm?.renderEvidence(attachmentId, request, signal),
    appRequest: async (attachmentId, request, signal) =>
      helm?.appRequest(attachmentId, request, signal) ??
      appDetachedV1(request.kind, "no-chat-host"),
    runs: Object.freeze({
      end: async (endRuns: boolean, runsClaimed: boolean) =>
        helm?.endTurns(endRuns, runsClaimed) ?? "ending",
      turnsEnded: async () => helm?.turnsEnded(),
    }),
    // Authoring sends these only once `startHelm` resolved, so Helm exists.
    programChild: (member, ...args) => helm!.programChildRequest(member, ...args),
    ...(databaseStore === undefined ? {} : { databaseStore: databaseStore.request }),
    ...(supervisor === undefined
      ? {}
      : {
          lifecycle: Object.freeze<ProjectLifecycleSupervisorV1>({
            requireReset: () => supervisor.requireReset(),
            request: (action) => supervisor.request(action),
          }),
        }),
    classifier: Object.freeze({
      configuration: classifier.configuration,
      helpersEnabled: classifier.helpersEnabled,
      ask: classifier.ask,
    }),
    async providerClaims(operation) {
      if (helmStores === undefined) throw new TypeError("provider claims open with the listener");
      return providerClaimOperation(helmStores.claims, helmStores.conversations, operation);
    },

    async listen(shell, userAssertionKey) {
      // Working state whose content cannot be read does not stop the start: it is moved aside and
      // starts empty, and the person is told (`openWorkingState`).
      const karstDirectory = project.karstDirectory;
      const told = (component: string) => (aside: WorkingStateSetAside) =>
        activity.emit(workingStateSetAsideNote(project.root, component, aside));
      // The queued sends first: the markers hold their counts.
      const runMarkerEntries = [HELM_RUN_QUEUES_FOLDER, HELM_RUN_MARKERS_FILE];
      helmStores = Object.freeze({
        claims: await openWorkingState({
          karstDirectory,
          directory: karstDirectory,
          entries: [PROVIDER_SESSION_CLAIMS_FILE],
          open: () => openProviderSessionClaims(karstDirectory, undefined, nodeOwnedDirectory),
          label: "Provider session claims",
          // A reload ends every process in the browser runtime, so none outlives its claim there.
          ...(browserProfile === undefined ? { consequence: PROVIDER_CLAIMS_SET_ASIDE_RISK } : {}),
          onSetAside: told("provider-session-claims"),
        }),
        conversations: await ConversationIndex.open(
          karstDirectory,
          nodeOwnedDirectory,
          told("conversations"),
          // The markers and queued sends name the chats: they move first, kept in a folder of their own.
          async () => {
            const folder = await moveWorkingStateAside({
              directory: join(karstDirectory, "state"),
              entries: runMarkerEntries,
            });
            return folder === undefined
              ? undefined
              : `Their Studio run markers and unsent queued messages were moved to ${relative(project.root, folder)}.`;
          },
        ),
      });
      runMarkers = await openWorkingState({
        karstDirectory,
        directory: join(karstDirectory, "state"),
        entries: runMarkerEntries,
        open: () =>
          openHelmRunMarkers(
            karstDirectory,
            browserProfile === undefined ? {} : { browserDirectory: true },
          ),
        label: "Studio run markers and unsent queued messages",
        onSetAside: told("helm"),
      });
      /** The served application; the replay's app writes run on its host (`replayInvoke`). */
      let application: ProjectBrowserApplicationAuthority | undefined;
      // FILE / LEDGER #6512 (the hardening ledger): karstbox's `load` lets its page choose the replay,
      // so the page chooses these writes' callables, arguments and invocation ids; each runs an
      // operation the served image admits, as the host's anonymous session.
      const appInvoke: ReplayAppInvoke = async (write) => {
        const record = gateway?.activeRecord;
        if (record === undefined || record === null || application?.replayInvoke === undefined)
          return { refused: "no-application" };
        return application.replayInvoke(record, {
          invocationId: write.invocationId,
          callableId: write.callableId,
          version: write.version,
          encodedArgs: write.args,
        });
      };
      const openedReplay = await openProjectReplay(project.root, undefined, appInvoke);
      // Logged as the replay logs its events: no model is offered for a fault, so no request
      // would show it.
      if (openedReplay !== undefined && "fault" in openedReplay)
        process.stderr.write(`replay: ${openedReplay.fault}; karst-replay is not offered\n`);
      replay = createProjectReplaySlot(project.root, openedReplay, undefined, appInvoke);
      let gatewayAuth: ProjectGatewayAuth | undefined;
      /** Whether the project holds an app account; none with auth disabled. */
      let appAccounts = async (): Promise<boolean> => false;
      let isLoginCookie: ((value: string) => boolean) | undefined;
      let adminLink: string | null | undefined;
      // Serving keeps its signer only; the key goes with this call.
      if (userAssertionKey !== undefined) {
        authEnabled = true;
        const signer = await projectUserAssertionSigner(userAssertionKey);
        const routeGate = await loadProjectRouteGate();
        const stateDirectory = join(project.karstDirectory, "state", "auth");
        const started = await startProjectAuth({
          configuration: project.configuration,
          stateDirectory,
          ...(browserProfile === undefined
            ? {}
            : {
                openDatabase: async () =>
                  (await import("@karst/os/browser-sqlite")).initializeBrowserAccountDatabase(
                    browserProfile,
                    stateDirectory,
                  ),
              }),
          environmentPath: input.environmentPath,
          browserPort,
          writeTerminal:
            dependencies.writeTerminal ?? ((line) => process.stderr.write(`${line}\n`)),
          ...(dependencies.browserAdvertisedOrigin === undefined
            ? {}
            : { advertisedOrigin: dependencies.browserAdvertisedOrigin }),
          ...(dependencies.browserHost === undefined ? {} : { bindHost: dependencies.browserHost }),
        });
        closeAuth = () => started.auth.close();
        appAccounts = () => holdsAppAccount(started.auth.accounts);
        isLoginCookie = started.auth.isLoginCookie;
        adminLink = started.adminLink;
        gatewayAuth = {
          ...started.auth,
          mintUserAssertion: signer.mint,
          routeGate,
          accountsRoute: routeGate.projectAccountsRoute(started.auth.accounts),
          statement: async () => projectAuthStatement(await authoring.acceptedCollections()),
        };
      }
      const projectStatus = createProjectStatus({
        retention:
          browserProfile === undefined
            ? nativeDatabaseKindRetention(project.karstDirectory)
            : browserDatabaseKindRetention(project.root),
        environmentPath: input.environmentPath,
        conversations: projectConversations({
          projectRoot: project.root,
          karstDirectory: project.karstDirectory,
          conversations: helmStores.conversations,
          replay,
        }),
        starter: recordedStarterTitleReader(project),
      });
      // Conversation changes and the project-changing author routes run shared with it.
      const mutations = createServingExclusion();
      const slot = replay;
      gateway = createProjectBrowserGateway({
        browserOrigin: `http://127.0.0.1:${String(browserPort)}/`,
        ...(dependencies.clientGraceMs === undefined
          ? {}
          : { clientGraceMs: dependencies.clientGraceMs }),
        locateStatement: authoring.locateStatement,
        refused: authoring.servedRefused,
        ...(gatewayAuth === undefined ? {} : { auth: gatewayAuth }),
        ...(dependencies.browserAdvertisedOrigin === undefined
          ? {}
          : { advertisedOrigin: dependencies.browserAdvertisedOrigin }),
        ...(browserProfile === undefined || dependencies.browserPageOrigin === undefined
          ? {}
          : { karstbox: { pageOrigin: dependencies.browserPageOrigin } }),
        ...(dependencies.browserHost === undefined ? {} : { bindHost: dependencies.browserHost }),
        application: (application = createLocalProcessProjectBrowserApplicationAuthority({
          fetch: nodeHttpEndpoints.fetch,
          ...(isLoginCookie === undefined ? {} : { isLoginCookie }),
        })),
        events: authoring.events,
        shell: projectShellAssetsFromData(shell),
        emit: authoring.emitActivity,
        ssr: ssrForConfiguration(project.configuration),
        ...(partialPreviewFenceForConfiguration(project.configuration)
          ? { partialPreviewFence: true }
          : {}),
        // Read before the opening writes history: a never-opened empty starter's first documents
        // start the dock centred. karstbox keeps its history in the browser and opens a seed.
        ...(browserProfile === undefined && unopenedStarter(project) === EMPTY_PAGE_STARTER
          ? { startsEmpty: true }
          : {}),
        // The environment Helm's Pi reads (`HelmLaunchDependencies.ambientEnv`); karstbox's Pi
        // profile lives in the browser.
        ...(browserProfile === undefined
          ? {
              loginRequired: () =>
                noProviderCredentialSource(
                  project.root,
                  dependencies.helmLaunch?.ambientEnv ?? process.env,
                ),
            }
          : {}),
        helm: () => helm,
        authorRequests: authoring.requests,
        projectReplay: replay,
        projectStatus,
        mutations,
        // The page's in-place load is karstbox's: natively a replay is fixed at the start (D18).
        ...(browserProfile === undefined
          ? {}
          : {
              projectReplayLoad: createProjectReplayLoad({
                slot,
                exclusion: mutations,
                status: () => projectStatus.read(),
                databaseKind,
                envRestartOnly: () => environmentHoldsRestartOnlyName(input.environmentPath),
                accounts: () => appAccounts(),
                conversations: () => helm,
                reset: () => replayReset,
              }),
            }),
        ...(browserProfile === undefined
          ? {
              projectLogs: createProjectLogs(project.root),
              projectResources: createProjectResourcesSampler({
                processes: () => authoring.resources(),
                ...(input.authoringThread === undefined
                  ? {}
                  : { authoringThread: input.authoringThread }),
                piThread: piWorkerThread,
              }),
            }
          : {}),
        // Unbound (undefined) until authoring builds its owner index.
        programOwners: () => (programOwners.indexed() ? programOwners : undefined),
        checkAttachments: authoring.checkAttachments,
        portsWired: authoring.portsWired,
      });
      browser = await startProjectBrowserService({
        gateway,
        port: browserPort,
        endpoints: nodeHttpEndpoints,
      });
      listening = Object.freeze({
        browserUrl: browser.browserUrl,
        ...(adminLink === undefined ? {} : { adminLink }),
      });
      return listening;
    },

    publishControl(early) {
      if (controlPublication !== undefined) return;
      controlPublication = startControlServer(
        project,
        controlDependenciesOf(dependencies),
        {
          ...(early.exportProject
            ? {
                exportProject: (request) => authoring.requests.control("exportProject", request),
              }
            : {}),
          ready: authoring.controlMembers.then((members) =>
            controlThrough(authoring.requests, members),
          ),
        },
        browserProfile,
      );
      controlPublication.catch(() => undefined);
    },

    async startHelm(ports: HelmAuthoringPortsV1) {
      if (listening === undefined || helmStores === undefined || replay === undefined)
        throw new TypeError("Helm starts after the listener");
      const configuration = dependencies.agentCompositionMaterial.startup.configuration;
      replayReset = ports.replayReset;
      if (browserProfile !== undefined)
        browserHelm = await createBrowserHelmLaunch(browserProfile, { replay });
      else replayListener = await startNativeReplay(replay);
      // Context selection quotes guidance to the conversation's agent: the project's instruction
      // set's, as a conversation of that owner is served it.
      const material = dependencies.agentCompositionMaterial;
      const contextGuidance = (ownerUserId: string | undefined) =>
        material.guidanceServingFor(material.instructionSet, ownerUserId).guidanceServing;
      // The controller stays with Helm; it reads serving's copy of the catalog values.
      const classifierController = createProjectClassifierController({
        client: classifier.client,
        stores,
        authoring: () => ports.classifier,
        catalogValues: helmMirror.catalogValues,
        ...(authoring.fence === undefined ? {} : { fence: authoring.fence }),
        checkSpelling: spelling.check,
      });
      const questions: HelmQuestionsPort | undefined =
        ports.questions === undefined
          ? undefined
          : Object.freeze({ open: helmMirror.openQuestions, ...ports.questions });
      let catalogComponents: ReturnType<typeof servedCatalogComponents> | undefined;
      helm = new HelmSessionSet({
        project,
        projectFs: nodeProjectRootFileSystem,
        activity,
        // Render evidence counts the subscribed pages on the gateway's feed.
        feedClients: () => gateway?.feedClients() ?? new Set(),
        // App requests read a document's tab and a tab's newest document from the gateway's record.
        carriers: {
          of: (clientId) => gateway?.carriers.of(clientId),
          newest: (tabId) => gateway?.carriers.newest(tabId),
          connected: () => gateway?.carriers.connected() ?? 0,
        },
        attachment: {
          attachConversation: ports.attachment.attachConversation,
          releaseAgent: ports.attachment.releaseAgent,
          liveAttachment: helmMirror.liveAttachment,
          heldAttachmentIds: helmMirror.heldAttachmentIds,
        },
        claims: helmStores.claims,
        conversations: helmStores.conversations,
        // The startup composition's: a new conversation takes the project's unless a Helm create names another.
        instructionSets: {
          projectDefault: dependencies.agentCompositionMaterial.instructionSet.selection,
          registry: dependencies.agentCompositionMaterial.instructionSets,
        },
        ...(runMarkers === undefined ? {} : { runMarkers }),
        writerHolds: ports.writerHolds,
        programProjectSource: programChatProjectSourceForConfiguration(configuration),
        ...(authEnabled ? { programOwner } : {}),
        createdPrograms: ports.createdPrograms,
        observeCreatedPrograms: (listener: () => void) => {
          createdProgramListeners.add(listener);
          return () => {
            createdProgramListeners.delete(listener);
          };
        },
        ...(ports.programs === undefined ? {} : { programs: ports.programs }),
        programLinks: helmMirror.programLinks,
        ...(ports.programRuns === undefined
          ? {}
          : {
              programRunCancel: ports.programRuns.cancel,
              programTurns: ports.programRuns.turns,
              programEnded: ports.programRuns.ended,
            }),
        ...(ports.listSource === undefined
          ? {}
          : {
              listSource: ports.listSource,
              sourceView: dependencies.agentCompositionMaterial.protocolDefinitions.some(
                (definition) => definition.id === "patch" || definition.id === "source-edit",
              )
                ? ("draft" as const)
                : ("accepted" as const),
            }),
        // The composer's catalog chips: the components the agent's own catalog teaches, read on
        // the first request and kept.
        catalogComponents: () =>
          (catalogComponents ??= servedCatalogComponents(
            dependencies.agentCompositionMaterial.servingProjection.posture,
          )),
        // A message typed while its conversation's chat question is open answers it: Helm reads
        // its copy of the open questions; the reply is authoring's to take.
        questions: () => questions,
        confirmOperation: ports.confirmOperation,
        previewQuestions: () => ports.previewQuestions,
        classifier: {
          controller: classifierController,
          context: (ownerUserId) => {
            const guidance = contextGuidance(ownerUserId);
            return {
              ...(guidance === undefined ? {} : { guidance }),
              program: ports.classifierProgramContext,
            };
          },
          // Context selection takes the same transport override as the controller's client.
          ...(dependencies.classifierClient === undefined
            ? {}
            : { contextClient: dependencies.classifierClient }),
          draftOnly: ports.draftOnly,
        },
        // A message's page context is validated against the running release,
        // the running `execution.runtimeTracking` and each program's current source basis.
        pageContext: {
          tracking: runtimeTrackingForConfiguration(project.configuration),
          // The cursor is the one the bootstrap grant and every delivery open of this record carry.
          runningSource() {
            const record = gateway?.activeRecord;
            return record === undefined || record === null
              ? undefined
              : {
                  versionId: record.browserRelease.versionId,
                  clientImageId: record.browserRelease.clientImageId,
                  head: record.acceptedHead,
                  serverCursor: {
                    epoch: record.promotionCursor.epoch,
                    seq: record.promotionCursor.seq,
                  },
                };
          },
          programBasis: async (basis) =>
            (await authoring.requests.program("observationBasis", basis)) ?? undefined,
          programCurrent: ports.programCurrent,
        },
        // History's latest, not the served head: that lags it while a delivery runs.
        latestAcceptedRevision: ports.latestAcceptedRevision,
        launch: {
          ...browserHelm?.launch,
          // Next-step ideas run natively only: karstbox's models go over its own bridge.
          ...(browserHelm === undefined ? { nextStepModels: () => stores().models() } : {}),
          // Chat titles run in both: karstbox's Pi profile reaches the provider over its bridge.
          chatTitleModels: () => stores().models(),
          // A replay conversation sends the replay's recorded continuations, in both runtimes.
          replayContinuation: (conversationId, settled, refused) =>
            replay?.current()?.continuation(conversationId, settled, refused),
          ...replayListener?.launch,
          ...dependencies.helmLaunch,
        },
      });
    },

    async controlServer() {
      if (controlPublication === undefined)
        throw new TypeError("the control channel was not published");
      await controlPublication;
    },

    async closeHelm() {
      stopEvents();
      programOwners.stop();
      const failures: unknown[] = [];
      // Pi goes before the agent server closes the socket its extension holds.
      if (!helmClosed) {
        try {
          await helm?.close();
          helmClosed = true;
        } catch (error) {
          failures.push(error);
        }
      }
      if (!browserHelmClosed) {
        try {
          // A held replay request lets go, so its stream ends with the listener.
          replay?.close();
          await browserHelm?.close();
          await replayListener?.close();
          browserHelmClosed = true;
        } catch (error) {
          failures.push(error);
        }
      }
      await spelling.close();
      throwFailures(failures, "Helm close failed");
    },

    async closeControl() {
      if (controlClosed) return;
      await (await controlPublication?.catch(() => undefined))?.close();
      controlClosed = true;
    },

    async closeListener() {
      const failures: unknown[] = [];
      if (!listenerClosed) {
        try {
          await browser?.close();
          listenerClosed = true;
        } catch (error) {
          failures.push(error);
        }
      }
      // After the listener: no client ends against owners the shutdown stops.
      gateway?.close();
      // After the listener; authoring's lifecycle stopped the store unless it died first.
      try {
        await databaseStore?.stop();
      } catch (error) {
        failures.push(error);
      }
      // After the listener: no request can reach a closed account store.
      if (!authClosed) {
        try {
          closeAuth?.();
          authClosed = true;
        } catch (error) {
          failures.push(error);
        }
      }
      throwFailures(failures, "browser listener close failed");
    },
  });
}

/**
 * One provider-session claim operation for an attachment authoring authorized. A claim conflict
 * refuses KST_PROVIDER_SESSION_IN_USE; the claims' owner process is this one.
 */
async function providerClaimOperation(
  claims: ProviderSessionClaims,
  conversations: ConversationIndex,
  operation: ProviderClaimOperationV1,
): Promise<ProjectControlProviderSessionResult> {
  const done = { kind: "provider-session" } as const;
  // The claim a conflict names: a release names the attachment's held session.
  const named =
    operation.action === "release-attachment"
      ? claims.heldForAttachment(operation.attachmentId)
      : {
          provider: "provider" in operation ? operation.provider : ("pi" as const),
          sessionId: "sessionId" in operation ? operation.sessionId : undefined,
        };
  try {
    switch (operation.action) {
      case "status": {
        const owner = claims.owner(operation.provider, operation.sessionId);
        return { ...done, inUse: owner !== undefined && owner !== operation.attachmentId };
      }
      case "claim": {
        // A terminal attaches only to Helm-owned conversations: no index row, or a development
        // row. An application- or program-owned one is refused whatever its policy, which also
        // cancels Pi's own `/resume` into it before Pi opens the file.
        const owner = conversations.ownerOf(operation.sessionId);
        if (operation.provider === "pi" && owner !== undefined && owner !== "helm") {
          throw providerSessionSelectionRefused("pi", "not-development-conversation");
        }
        await claims.claim({
          provider: operation.provider,
          sessionId: operation.sessionId,
          attachmentId: operation.attachmentId,
          ownerPid: process.pid,
        });
        return done;
      }
      case "bind-child":
        await claims.bindChild({
          provider: operation.provider,
          sessionId: operation.sessionId,
          attachmentId: operation.attachmentId,
          childPid: operation.childPid,
        });
        return done;
      case "reserve-transition":
        return {
          ...done,
          reservationToken: await claims.reserveTransition({
            provider: operation.provider,
            attachmentId: operation.attachmentId,
            ownerPid: process.pid,
          }),
        };
      case "bind-transition-child":
        await claims.bindTransitionChild({
          attachmentId: operation.attachmentId,
          token: operation.token,
          childPid: operation.childPid,
        });
        return done;
      case "finish-transition":
        await claims.finishTransition({
          attachmentId: operation.attachmentId,
          token: operation.token,
          sessionId: operation.sessionId,
          ...(operation.childPid === undefined ? {} : { childPid: operation.childPid }),
        });
        return done;
      case "release-unbound-after-exit":
        await claims.releaseUnboundAfterExit({
          attachmentId: operation.attachmentId,
          childPid: operation.childPid,
        });
        return done;
      case "abandon-unlaunched":
        await claims.abandonUnlaunched(operation.attachmentId);
        return done;
      case "release-attachment":
        if (claims.hasClaimsForAttachment(operation.attachmentId))
          await claims.releaseAttachment(operation.attachmentId);
        return done;
    }
  } catch (error) {
    if (!(error instanceof ProviderSessionClaimError)) throw error;
    throw providerSessionInUse(
      named?.provider ?? "pi",
      named?.sessionId ?? "unknown",
      error.reason,
    );
  }
}

function throwFailures(failures: readonly unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}
