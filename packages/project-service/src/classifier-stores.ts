// The route and classifier settings and the classifier for one project, resolved like `agent-provider.json`
// and `auth.json`: native projects use `.karst/state/{route,classifier}.json` and Pi's agent directory; the
// karstbox keeps them in its persisted Pi profile directory. The provider credential is
// Pi's, in `auth.json`.
import { dirname, join } from "node:path";

import { helmConfigurationPaths, type HelmConfigurationPaths } from "./helm-configuration.js";
import type { NextStepsModels } from "./next-steps.js";
import { piService } from "./pi-service.js";
import type { LocatedProjectRoot } from "./project-root.js";
import {
  CLASSIFIER_CONFIGURATION,
  createClassifierClient,
  supportedClassifierModel,
  type ClassifierClient,
  type ClassifierClientOverridesV1,
  type ClassifierSelection,
} from "@karst/classifier/client";
import type { ClassifierModels } from "@karst/classifier/host-types";
import type { ServingClassifierV1 } from "@karst/classifier/resolve-target";
import type { ClassifierFileLocation } from "@karst/classifier/files";
import {
  ROUTE_SETTINGS_FILE,
  createRouteSettingsStore,
  type RouteSettingsStore,
} from "@karst/classifier/route-settings";
import {
  CLASSIFIER_SETTINGS_FILE,
  createClassifierSettingsStore,
  classifierProjectSettingsLocation,
  type ClassifierSettingsStore,
} from "@karst/classifier/settings-store";
import { classifierWireLogLocation, createClassifierWireLog } from "@karst/classifier/wire-log";

export interface ClassifierStores {
  /** The project route and per-conversation overrides, in `route.json` beside `classifier.json`. */
  readonly routes: RouteSettingsStore;
  readonly settings: ClassifierSettingsStore;
  /** Pi's read-only models through the service's Pi port, re-read per call so a login applies at once. */
  models(): Promise<ClassifierModels & NextStepsModels>;
  /** The saved model and Pi's read-only models, read per call so a change or login applies at once. */
  selection(): Promise<ClassifierSelection>;
  /** Whether Pi has a credential (saved or ambient) for the saved model's provider. */
  hasCredential(): Promise<boolean>;
  /** The wire log beside `classifier.json`; every classifier client of these stores logs here. */
  readonly wireLog?: ClassifierFileLocation;
}

/** Pi's files in one agent directory, as Pi lays them out. */
export function piAgentDirectoryPaths(agentDir: string): HelmConfigurationPaths {
  return {
    agentDir,
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    modelsStorePath: join(agentDir, "models-store.json"),
  };
}

/** `browserAgentDirectory`: karstbox's Pi profile directory, in Edge's in-memory namespace. */
export function createClassifierStores(
  project: LocatedProjectRoot,
  env: Readonly<Record<string, string | undefined>>,
  browserAgentDirectory?: string,
): ClassifierStores {
  return browserAgentDirectory === undefined
    ? classifierStoresAt(
        classifierProjectSettingsLocation(project),
        helmConfigurationPaths(project.root, env),
      )
    : classifierStoresAt(
        { path: join(browserAgentDirectory, CLASSIFIER_SETTINGS_FILE), browserDirectory: true },
        piAgentDirectoryPaths(browserAgentDirectory),
      );
}

/** The stores over one `classifier.json` and Pi's files at `paths`; `route.json` and the wire log sit beside `classifier.json`. */
export function classifierStoresAt(
  settingsLocation: ClassifierFileLocation,
  paths: HelmConfigurationPaths,
): ClassifierStores {
  const settings = createClassifierSettingsStore(settingsLocation);
  const routes = createRouteSettingsStore({
    ...settingsLocation,
    path: join(dirname(settingsLocation.path), ROUTE_SETTINGS_FILE),
  });
  const models = (): Promise<ClassifierModels & NextStepsModels> => piService.models(paths);
  const selection = async (): Promise<ClassifierSelection> => {
    const saved = await settings.read();
    // The store admits only supported models.
    return {
      model: supportedClassifierModel(saved.provider, saved.model)!,
      models: await models(),
    };
  };
  return Object.freeze({
    routes,
    settings,
    models,
    selection,
    async hasCredential() {
      const { model, models } = await selection();
      return (await models.checkAuth(model.provider)) !== undefined;
    },
    wireLog: classifierWireLogLocation(settingsLocation),
  });
}

/**
 * Serving's classifier over `stores`: one client, built on first use, for the controller's turns
 * and authoring's `resolve_target` requests, so both log through one wire-log queue.
 */
export function createServingClassifierV1(input: {
  readonly stores: () => ClassifierStores;
  readonly client?: ClassifierClientOverridesV1;
}): ServingClassifierV1 & { client(): ClassifierClient } {
  let client: ClassifierClient | undefined;
  const clientOf = (): ClassifierClient => {
    if (client !== undefined) return client;
    const stores = input.stores();
    client = createClassifierClient({
      ...input.client,
      selection: () => stores.selection(),
      ...(stores.wireLog === undefined ? {} : { onWire: createClassifierWireLog(stores.wireLog) }),
    });
    return client;
  };
  return Object.freeze({
    configuration: input.client?.configuration ?? CLASSIFIER_CONFIGURATION,
    client: clientOf,
    async helpersEnabled() {
      try {
        const stores = input.stores();
        return (await stores.settings.read()).helpers && (await stores.hasCredential());
      } catch {
        return false;
      }
    },
    ask: (request: Omit<Parameters<ClassifierClient["ask"]>[0], "signal">, signal?: AbortSignal) =>
      clientOf().ask(signal === undefined ? request : { ...request, signal }),
  });
}
