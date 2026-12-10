/** Browser transport of Files' source list, read and asset routes (`FilesSourcePort`). */
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";

import {
  APPLICATION_PROJECTION_PATHS_V1,
  parseApplicationProjectionReplyV1,
  type ApplicationSourceAssetsReplyV1,
  type ApplicationSourceListReplyV1,
  type ApplicationSourceReadReplyV1,
} from "../projection-protocol";
import {
  APPLICATION_PAGE,
  applicationSender,
  type ApplicationChannelOptions,
  type ApplicationReply,
} from "./application-channel";
import type { FilesSourcePort, FilesSourceRefusal } from "./file-store";

/**
 * Files' list and read routes as the tools answer: a served reply is the tool's result, and a
 * refusal its refusal with the route's diagnostics. The asset read answers 200 with the bytes, which
 * come back as a Blob of the served type. No service, no client id and an unknown outcome reject.
 */
export function createFilesSourceChannel(options: ApplicationChannelOptions): FilesSourcePort {
  const send = applicationSender(options);
  const answer = <T>(reply: ApplicationReply<T>): T | FilesSourceRefusal => {
    if (reply.kind === "served") return reply.value;
    if (reply.kind === "refused")
      return { outcome: "refused", diagnostics: { items: reply.diagnostics } };
    throw new Error(reply.kind === "unavailable" ? "This project serves no source" : reply.message);
  };
  return {
    list: async (request) =>
      answer(
        await send<ApplicationSourceListReplyV1>(
          APPLICATION_PROJECTION_PATHS_V1.sourceList,
          request,
        ),
      ),
    read: async (request) =>
      answer(
        await send<ApplicationSourceReadReplyV1>(
          APPLICATION_PROJECTION_PATHS_V1.sourceRead,
          request,
        ),
      ),
    assets: async () =>
      answer(
        await send<ApplicationSourceAssetsReplyV1>(
          APPLICATION_PROJECTION_PATHS_V1.sourceAssets,
          {},
        ),
      ),
    asset: async (path) => {
      const clientId = options.clientId();
      if (clientId === null) throw new Error("This project serves no source");
      const response = await options.fetch(APPLICATION_PROJECTION_PATHS_V1.sourceAsset, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify({ path }),
        cache: "no-store",
      });
      if (response.status === 200) return response.blob();
      if (response.status === 404) throw new Error("This project serves no source");
      const reply = parseApplicationProjectionReplyV1(
        APPLICATION_PROJECTION_PATHS_V1.sourceAsset,
        JSON.parse(await response.text()) as unknown,
      );
      if (reply.outcome !== "refused")
        throw new Error(
          `the service answered ${reply.outcome} with HTTP ${String(response.status)}`,
        );
      return { outcome: "refused", diagnostics: { items: reply.diagnostics } };
    },
  };
}

/** The current shell's Files source channel. */
export function filesSourcePageChannel(): FilesSourcePort {
  return createFilesSourceChannel(APPLICATION_PAGE);
}
