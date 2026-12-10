// The browser runtime's photo search: each call goes to the page through the `photos` broker op, and
// from there to the site's Worker (`../photo-route.ts`), which holds the key. The answer is the
// Worker's own, already checked there.
import {
  PHOTO_REFUSAL_REASONS,
  photoDeadline,
  type FoundPhoto,
  type PhotoRefusal,
  type PhotoService,
} from "@karst/os/photo-search";

import type { BrokerClient } from "../../web/protocol.js";
import { broker as runtimeBroker } from "./broker.js";

export function pagePhotoService(
  broker: () => Pick<BrokerClient, "request"> = runtimeBroker,
): PhotoService {
  async function call(
    operation: "search" | "download",
    request: unknown,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly photos?: unknown; readonly tracked?: unknown } | PhotoRefusal> {
    const deadline = photoDeadline(signal);
    deadline.throwIfAborted();
    let off = () => {};
    try {
      const { status, body } = await Promise.race([
        broker().request("photos", { operation, body: JSON.stringify(request) }),
        new Promise<never>((_, reject) => {
          const stop = () => reject(deadline.reason as Error);
          deadline.addEventListener("abort", stop, { once: true });
          off = () => deadline.removeEventListener("abort", stop);
        }),
      ]);
      const answer = (JSON.parse(body) ?? {}) as Readonly<Record<string, unknown>>;
      if (status === 200) return { photos: answer.photos, tracked: answer.tracked };
      const refused = PHOTO_REFUSAL_REASONS.find((reason) => reason === answer.refused);
      return { refused: refused ?? "unavailable" };
    } catch {
      signal?.throwIfAborted();
      return { refused: "unavailable" };
    } finally {
      off();
    }
  }
  return Object.freeze<PhotoService>({
    async search(request, signal) {
      const answer = await call("search", request, signal);
      if ("refused" in answer) return answer;
      return Array.isArray(answer.photos)
        ? { photos: answer.photos as readonly FoundPhoto[] }
        : { refused: "unavailable" };
    },
    async track(download, signal) {
      const answer = await call("download", { download }, signal);
      if ("refused" in answer) return answer;
      return answer.tracked === true ? { tracked: true } : { refused: "unavailable" };
    },
  });
}
