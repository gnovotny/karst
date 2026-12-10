// Classifier authoring settings: `classifier.json`, resolved like `agent-provider.json` (native `.karst/state/`,
// the persisted Pi profile in karstbox). The route is in `route.json` (`route-settings.ts`).
import { join } from "node:path";

import {
  DEFAULT_CLASSIFIER_PROVIDER,
  defaultClassifierModel,
  supportedClassifierModel,
  type ClassifierProvider,
} from "./client.js";
import {
  ClassifierStoreError,
  exactKeys,
  parseJson,
  readFramedFile,
  replaceOwnerOnly,
  serializeByPath,
  type ClassifierFileLocation,
} from "./files.js";

export const CLASSIFIER_SETTINGS_FILE = "classifier.json";
const SETTINGS_FORMAT = 6 as const;
const SETTINGS_MAX_BYTES = 262_144;
const LABEL = "the saved classifier settings";

export interface ClassifierSettings {
  /** Which provider serves the classifier; its credential is Pi's. */
  readonly provider: ClassifierProvider;
  /** The provider's model in `CLASSIFIER_MODELS`, by Pi's catalog id. */
  readonly model: string;
  readonly helpers: boolean;
  readonly spellCheck: boolean;
  /** Whether a saved Helm turn asks the answering provider for next-step ideas; not a classifier setting. */
  readonly nextSteps: boolean;
  /** Whether a new Helm chat's first message gets a short title from a cheap model; not a classifier setting. */
  readonly chatTitles: boolean;
}

export const DEFAULT_CLASSIFIER_SETTINGS: ClassifierSettings = Object.freeze({
  provider: DEFAULT_CLASSIFIER_PROVIDER,
  model: defaultClassifierModel(DEFAULT_CLASSIFIER_PROVIDER).catalogModel,
  helpers: false,
  spellCheck: true,
  nextSteps: true,
  chatTitles: true,
});

export interface ClassifierSettingsStore {
  /** The saved settings, or the defaults when the file is absent. */
  read(): Promise<ClassifierSettings>;
  /** Validate and replace the whole record. Prefer `update` for any change derived from current values. */
  replace(settings: ClassifierSettings): Promise<void>;
  /**
   * Read, apply `fn`, validate and write, serialized per file within this process, so concurrent
   * updates never lose each other's changes.
   */
  update(fn: (current: ClassifierSettings) => ClassifierSettings): Promise<void>;
}

/** Local projects: `.karst/state/classifier.json`. */
export function classifierProjectSettingsLocation(project: {
  readonly karstDirectory: string;
}): ClassifierFileLocation {
  return { path: join(project.karstDirectory, "state", CLASSIFIER_SETTINGS_FILE) };
}

/** Strictly validate a settings value, as read from disk or supplied to `replace`. */
export function ownClassifierSettings(value: unknown): ClassifierSettings {
  if (
    !exactKeys(value, [
      "format",
      "provider",
      "model",
      "helpers",
      "spellCheck",
      "nextSteps",
      "chatTitles",
    ]) ||
    value.format !== SETTINGS_FORMAT
  )
    throw new ClassifierStoreError("malformed", `${LABEL} are malformed or unsupported`);
  return validated(value);
}

function validated(value: Record<string, unknown>): ClassifierSettings {
  const { provider, model, helpers, spellCheck, nextSteps, chatTitles } = value;
  const entry =
    typeof provider === "string" && typeof model === "string"
      ? supportedClassifierModel(provider, model)
      : undefined;
  if (
    entry === undefined ||
    typeof helpers !== "boolean" ||
    typeof spellCheck !== "boolean" ||
    typeof nextSteps !== "boolean" ||
    typeof chatTitles !== "boolean"
  )
    throw new ClassifierStoreError(
      "invalid-setting",
      `${LABEL} have an unsupported model or an invalid toggle`,
    );
  return Object.freeze({
    provider: entry.provider,
    model: entry.catalogModel,
    helpers,
    spellCheck,
    nextSteps,
    chatTitles,
  });
}

export function createClassifierSettingsStore(
  location: ClassifierFileLocation,
): ClassifierSettingsStore {
  const read = async () => {
    const source = await readFramedFile(location, LABEL, SETTINGS_MAX_BYTES);
    return source === null
      ? DEFAULT_CLASSIFIER_SETTINGS
      : ownClassifierSettings(parseJson(source, LABEL));
  };
  const write = async (settings: ClassifierSettings) => {
    const own = validated({ ...settings } as Record<string, unknown>);
    await replaceOwnerOnly(location, `${JSON.stringify({ format: SETTINGS_FORMAT, ...own })}\n`);
    return own;
  };
  return Object.freeze({
    read,
    async replace(settings: ClassifierSettings) {
      await serializeByPath(location.path, async () => {
        await write(settings);
      });
    },
    update(fn: (current: ClassifierSettings) => ClassifierSettings) {
      return serializeByPath(location.path, async () => {
        await write(fn(await read()));
      });
    },
  });
}
