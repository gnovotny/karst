/**
 * Browser transport shared by the application routes (`docs/specs/helm.md#browser-routes`): the
 * Structure tab's (`projection-channel.ts`), Files' source reads (`files-source-channel.ts`) and
 * Settings' app stylesheet (`app-stylesheet-channel.ts`). Every reply is owned by its route's
 * parser; a body that is not one, a status that does not match its outcome, a failed fetch, an
 * `uncertain` write and any write answered with a status of 500 or more (the route can fail after
 * the save ran) are `unknown`. An unknown write may have saved, so it may be retried with the same
 * `requestId`; an unknown read changed nothing.
 */
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";

import {
  APP_STYLESHEET_PATHS_V1,
  isAppStylesheetPathV1,
  parseAppStylesheetReplyV1,
  type AppStylesheetPathV1,
} from "../app-stylesheet-protocol";
import {
  APPLICATION_PROJECTION_PATHS_V1,
  parseApplicationProjectionReplyV1,
  type ApplicationProjectionDiagnosticV1,
  type ApplicationProjectionPathV1,
} from "../projection-protocol";
import { errorText, requestFailureText } from "./request-failure";

export type ApplicationReply<T> =
  | { readonly kind: "served"; readonly value: T }
  | { readonly kind: "refused"; readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

export interface ApplicationChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** Each diagnostic as `CODE: message`; a message that already starts with its code is kept as it is. */
export const applicationDiagnosticsText = (
  diagnostics: readonly ApplicationProjectionDiagnosticV1[],
): string =>
  diagnostics
    .map((item) =>
      item.message.startsWith(item.code) ? item.message : `${item.code}: ${item.message}`,
    )
    .join("; ");

/** The routes that save; every other application route only reads or checks. */
const isWrite = (path: ApplicationProjectionPathV1 | AppStylesheetPathV1): boolean =>
  path === APPLICATION_PROJECTION_PATHS_V1.write || path === APP_STYLESHEET_PATHS_V1.write;

/** The reply parsers tie each served outcome to its path, so the served reply is the path's. */
export function applicationSender(options: ApplicationChannelOptions) {
  return async <T>(
    path: ApplicationProjectionPathV1 | AppStylesheetPathV1,
    body: unknown,
  ): Promise<ApplicationReply<T>> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    const effect = isWrite(path) ? "write" : "read";
    let answered = false;
    try {
      const response = await options.fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      answered = true;
      if (response.status === 404) return { kind: "unavailable" };
      const value = JSON.parse(await response.text()) as unknown;
      const reply = isAppStylesheetPathV1(path)
        ? parseAppStylesheetReplyV1(path, value)
        : parseApplicationProjectionReplyV1(path, value);
      if (reply.outcome === "refused" || reply.outcome === "uncertain") {
        if (response.status === 200)
          throw new Error("the service answered a refusal with HTTP 200");
        // A write's own refusal is 409; its 5xx is the route failing, which may have saved.
        const failed =
          reply.outcome === "uncertain" || (effect === "write" && response.status >= 500);
        return failed
          ? {
              kind: "unknown",
              message: requestFailureText(
                effect,
                answered,
                applicationDiagnosticsText(reply.diagnostics),
              ),
            }
          : { kind: "refused", diagnostics: reply.diagnostics };
      }
      if (response.status !== 200)
        throw new Error(
          `the service answered ${reply.outcome} with HTTP ${String(response.status)}`,
        );
      return { kind: "served", value: reply as T };
    } catch (error) {
      return { kind: "unknown", message: requestFailureText(effect, answered, errorText(error)) };
    }
  };
}

/** The current page's fetch and client id. */
export const APPLICATION_PAGE: ApplicationChannelOptions = {
  fetch: (url, init) => globalThis.fetch(url, init),
  clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
};
