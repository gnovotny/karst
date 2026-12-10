// A classifier over one explicit API key, held in memory, for tests that answer Pi's request with a
// fake fetch. Pi's built-in catalog and `karst`, as the service registers it; no credential file is
// read or written.
import { registerKarstProvider, staticOpenRouterCatalog } from "../../src/karst-provider-config.js";
import { importPiLibrary } from "../../src/pi-library.js";
import { piModelsOver, type PiModels } from "../../src/pi-service-operations.js";
import {
  DEFAULT_CLASSIFIER_PROVIDER,
  defaultClassifierModel,
  type ClassifierModelEntry,
  type ClassifierProvider,
} from "@karst/classifier/client";

/**
 * `model`: a provider's default model, or any model entry. `env`: provider-scoped values such as
 * Cloudflare's `CLOUDFLARE_ACCOUNT_ID`. Created once, on first use.
 */
export function apiKeySelection(
  apiKey: string,
  model: ClassifierProvider | ClassifierModelEntry = DEFAULT_CLASSIFIER_PROVIDER,
  env?: Readonly<Record<string, string>>,
): () => Promise<{ readonly model: ClassifierModelEntry; readonly models: PiModels }> {
  const entry = typeof model === "string" ? defaultClassifierModel(model) : model;
  const { provider } = entry;
  let classifier:
    | Promise<{ readonly model: ClassifierModelEntry; readonly models: PiModels }>
    | undefined;
  return () =>
    (classifier ??= (async () => {
      const { ModelRuntime } = await importPiLibrary();
      const credential = {
        type: "api_key" as const,
        key: apiKey,
        ...(env === undefined ? {} : { env: { ...env } }),
      };
      const readOnly = async (): Promise<never> => {
        throw new Error("the classifier key classifier is read-only");
      };
      const models = await ModelRuntime.create({
        credentials: {
          async read(id: string) {
            return id === provider ? credential : undefined;
          },
          async list() {
            return [{ providerId: provider, type: "api_key" as const }];
          },
          modify: readOnly,
          delete: readOnly,
        },
        modelsPath: null,
        refreshOnCreate: false,
        allowModelNetwork: false,
      });
      registerKarstProvider(models, await staticOpenRouterCatalog(ModelRuntime));
      return { model: entry, models: piModelsOver(models) };
    })());
}
