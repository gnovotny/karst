/** Browser transport of Settings' app stylesheet read and write (`app-stylesheet-protocol.ts`). */
import {
  APP_STYLESHEET_PATHS_V1,
  type AppStylesheetReplyV1,
  type AppStylesheetWriteReplyV1,
  type AppStylesheetWriteRequestV1,
} from "../app-stylesheet-protocol";
import {
  APPLICATION_PAGE,
  applicationSender,
  type ApplicationChannelOptions,
  type ApplicationReply,
} from "./application-channel";

/** Settings' app stylesheet routes, answered as the other application routes are. */
export interface AppStylesheetChannel {
  /** The app stylesheet at the accepted head. */
  stylesheet(): Promise<ApplicationReply<AppStylesheetReplyV1>>;
  /** Replaces the app stylesheet's text read at `basis`, as one revision. */
  writeStylesheet(
    request: AppStylesheetWriteRequestV1,
  ): Promise<ApplicationReply<AppStylesheetWriteReplyV1>>;
}

export function createAppStylesheetChannel(
  options: ApplicationChannelOptions,
): AppStylesheetChannel {
  const send = applicationSender(options);
  return {
    stylesheet: () => send<AppStylesheetReplyV1>(APP_STYLESHEET_PATHS_V1.read, {}),
    writeStylesheet: (request) =>
      send<AppStylesheetWriteReplyV1>(APP_STYLESHEET_PATHS_V1.write, request),
  };
}

/** The current shell's app stylesheet channel. */
export function appStylesheetPageChannel(): AppStylesheetChannel {
  return createAppStylesheetChannel(APPLICATION_PAGE);
}
