// The service's Pi port: each call is a request to the shared Pi Worker (`pi-worker-host.ts`),
// which runs it with `pi-service-operations.ts`, so the service's main isolate loads nothing from
// Pi, natively and in the browser runtime alike.
import type { HelmConfigurationPaths } from "./helm-configuration.js";
import type {
  PiModels,
  PiService,
  RelayedRequest,
  RelayedResponse,
} from "./pi-service-operations.js";
import { piWorkerCall } from "./pi-worker-host.js";

/** The caller's side of a relayed fetch: `fetch` answering one request the Worker made. */
function relayedFetchCallback(
  fetch: typeof globalThis.fetch,
): (request: RelayedRequest, signal: AbortSignal) => Promise<RelayedResponse> {
  return async (request, signal) => {
    const answer = await fetch(request.url, {
      signal,
      method: request.method,
      headers: request.headers.map(([name, value]) => [name, value] as [string, string]),
      ...(request.body === null ? {} : { body: request.body }),
      ...(request.cache === undefined ? {} : { cache: request.cache }),
      ...(request.redirect === undefined ? {} : { redirect: request.redirect }),
    });
    return {
      status: answer.status,
      statusText: answer.statusText,
      headers: [...answer.headers],
      body: await answer.text(),
    };
  };
}

export const piService: PiService = Object.freeze({
  call: piWorkerCall,
  /**
   * Each method is one request, over a runtime the Worker creates for it, so every call re-reads
   * Pi's files as a new runtime per call did in process.
   */
  async models(paths: HelmConfigurationPaths): Promise<PiModels> {
    return Object.freeze({
      getModel: (provider, id) => piWorkerCall("models.getModel", { paths, provider, id }),
      getModelOfType: (type, provider, id) =>
        piWorkerCall("models.getModelOfType", { paths, type, provider, id }),
      checkAuth: (provider) => piWorkerCall("models.checkAuth", { paths, provider }),
      classify: (model, context, { signal, maxRetries, fetch }) =>
        piWorkerCall(
          "models.classify",
          { paths, model, context, ...(maxRetries === undefined ? {} : { maxRetries }) },
          {
            ...(signal === undefined ? {} : { signal }),
            // A test's transport: its requests come back to this thread.
            ...(fetch === undefined ? {} : { callbacks: { fetch: relayedFetchCallback(fetch) } }),
          },
        ),
      completeSimple: (model, context, options = {}) => {
        const { signal, ...rest } = options;
        return piWorkerCall(
          "models.completeSimple",
          { paths, model, context, options: rest },
          signal === undefined ? undefined : { signal },
        );
      },
    } satisfies PiModels);
  },
});
