/**
 * The handlers of `photo_search` and `photo_use` over the host's photo search: in the browser runtime
 * the site's Worker through the page (`HostNetworkFacts.photos`), natively Unsplash itself with the
 * service process's own environment variable `UNSPLASH_ACCESS_KEY`. The project's `.env` never
 * names the key, and neither the app server nor a package manager inherits it.
 */
import { fixProjectChangeDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import {
  PHOTO_TOOL_MAX_PHOTOS,
  photoNotFoundV1,
  photoSearchUnavailableV1,
  type PhotoToolHandlersV1,
} from "@karst/authoring-surface/photo-tools";
import { nodeHostNetworkFacts } from "@karst/os/node";
import {
  ownPhotoSearchRequest,
  UNSPLASH_KEY_ENV,
  unsplashPhotoService,
  type FoundPhoto,
  type PhotoService,
} from "@karst/os/photo-search";

/** Found photos a service holds for `photo_use`; the oldest go first. */
const HELD_PHOTOS = 500;
const REFERRAL = "utm_source=karst&utm_medium=referral";

/** This host's photo search, or undefined when it has none. */
export function hostPhotoService(browserRuntime: boolean): PhotoService | undefined {
  if (browserRuntime) return nodeHostNetworkFacts.photos;
  const key = process.env[UNSPLASH_KEY_ENV];
  return key === undefined || key === "" ? undefined : unsplashPhotoService(key);
}

function answer(photos: readonly object[], diagnostics: readonly GateDiagnostic[]) {
  return Object.freeze({
    revision: 1,
    outcome: diagnostics.length === 0 ? "ok" : "refused",
    photos,
    diagnostics,
  });
}

function malformed(tool: string, reason: string) {
  return answer(
    [],
    [serveRegisteredDiagnosticV1(fixProjectChangeDiagnostic({ reason, path: tool }))],
  );
}

/** The handlers of one service, which hold what its searches found. */
export function photoToolHandlers(photos: PhotoService): PhotoToolHandlersV1 {
  const held = new Map<string, FoundPhoto>();
  return Object.freeze<PhotoToolHandlersV1>({
    async photo_search(args, _context, signal) {
      const request = ownPhotoSearchRequest(args);
      if (request === undefined)
        return malformed(
          "photo_search",
          "photo_search takes exactly {query: 1 to 200 characters, count: 1 to 10}",
        );
      const found = await photos.search(request, signal);
      if ("refused" in found) return answer([], [photoSearchUnavailableV1(found.refused)]);
      for (const photo of found.photos) {
        held.delete(photo.id);
        held.set(photo.id, photo);
      }
      for (const id of held.keys()) {
        if (held.size <= HELD_PHOTOS) break;
        held.delete(id);
      }
      return answer(
        found.photos.map(({ id, description, width, height, photographer }) => ({
          id,
          description,
          width,
          height,
          photographer,
        })),
        [],
      );
    },

    async photo_use(args, _context, signal) {
      const { ids, ...extra } = args;
      if (
        Object.keys(extra).length > 0 ||
        !Array.isArray(ids) ||
        ids.length === 0 ||
        ids.length > PHOTO_TOOL_MAX_PHOTOS ||
        !ids.every((id): id is string => typeof id === "string" && id !== "" && id.length <= 64)
      )
        return malformed("photo_use", "photo_use takes exactly {ids: 1 to 10 photo ids}");
      const chosen = [...new Set(ids)];
      const missing = chosen.filter((id) => !held.has(id));
      if (missing.length > 0) return answer([], [photoNotFoundV1(missing)]);
      const used: object[] = [];
      // The photos are read before the first call: another search may drop one meanwhile.
      for (const photo of chosen.map((id) => held.get(id)!)) {
        const tracked = await photos.track(photo.download, signal);
        // A photo whose use Unsplash was not told of has no URL; the ones before it keep theirs.
        if ("refused" in tracked) return answer(used, [photoSearchUnavailableV1(tracked.refused)]);
        used.push({
          id: photo.id,
          url: photo.url,
          photographer: photo.photographer,
          photographerUrl: withReferral(photo.photographerUrl),
          unsplashUrl: `https://unsplash.com/?${REFERRAL}`,
        });
      }
      return answer(used, []);
    },
  });
}

function withReferral(page: string): string {
  const url = new URL(page);
  url.search = REFERRAL;
  return url.href;
}
