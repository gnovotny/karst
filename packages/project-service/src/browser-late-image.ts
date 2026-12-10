// Install the selected deployed image's late agent packs before first Helm use, and read one file of
// a late pack (the release's runtime archive, which an export embeds).
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  browserImageUrl,
  BrowserRuntimeProfileError,
  type BrowserRuntimeProfile,
  type BrowserRuntimePack,
} from "@karst/os/browser-profile";

export type BrowserLateGroup = "agent";

export interface BrowserLateImageHost {
  /** Ready decompressed pack bytes from the image Service Worker. */
  readonly fetchPack: (path: string, timeoutMs: number) => Promise<Uint8Array>;
}

const STARTER = "starter/";
/**
 * Where the late packs' starter files go: the page mounts the image's own `node_modules` layer at
 * `<this>/node_modules` (`browser-runtime/web/supervisor.js`), and `/workspace/node_modules` serves
 * it where the image holds the package. The project's folder never receives
 * them, and they read as the image's files.
 */
const BROWSER_LATE_STARTER = "/.browser-runtime/late-starter";

const installs = new Map<string, Promise<void>>();

/** Installs `group` once per service process and image version; concurrent callers share one install. */
export function installBrowserLateImage(
  profile: Pick<BrowserRuntimeProfile, "imageVersion" | "authority" | "packs">,
  group: BrowserLateGroup,
  options: Readonly<{ host?: BrowserLateImageHost; root?: string }> = {},
): Promise<void> {
  const root = options.root ?? BROWSER_LATE_STARTER;
  const key = `${profile.imageVersion}\0${group}\0${root}`;
  let pending = installs.get(key);
  if (pending === undefined) {
    pending = (async () =>
      install(profile, group, options.host ?? browserLateImageHost(profile), root))();
    installs.set(key, pending);
    pending.catch(() => installs.delete(key));
  }
  return pending;
}

async function install(
  profile: Pick<BrowserRuntimeProfile, "imageVersion" | "authority" | "packs">,
  group: BrowserLateGroup,
  host: BrowserLateImageHost,
  root: string,
): Promise<void> {
  const packs = profile.packs.filter((pack) => pack.late === group);
  const timeoutMs = profile.authority.timeouts.probeMs;
  for (const pack of packs) {
    const { entries, payload } = await packContent(host, pack, timeoutMs);
    for (const entry of entries) {
      const bytes = payload.subarray(entry.offset, entry.offset + entry.size);
      for (const path of entry.paths) {
        if (!path.startsWith(STARTER)) continue;
        const target = join(root, path.slice(STARTER.length));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
    }
  }
}

/**
 * One file of the image's late `group` packs, by its image path, fetched from the image Service
 * Worker as `installBrowserLateImage` fetches packs; nothing is written. A path no such pack holds
 * is the image's defect (`boot-config-invalid`).
 */
export async function readBrowserLateImageFile(
  profile: Pick<BrowserRuntimeProfile, "imageVersion" | "authority" | "packs">,
  group: "export",
  path: string,
  options: Readonly<{ host?: BrowserLateImageHost }> = {},
): Promise<Uint8Array> {
  const host = options.host ?? browserLateImageHost(profile);
  for (const pack of profile.packs.filter((candidate) => candidate.late === group)) {
    const { entries, payload } = await packContent(host, pack, profile.authority.timeouts.probeMs);
    const entry = entries.find((candidate) => candidate.paths.includes(path));
    if (entry !== undefined) return payload.slice(entry.offset, entry.offset + entry.size);
  }
  throw new BrowserRuntimeProfileError("boot-config-invalid");
}

/**
 * Every file of the image's late `group` packs under the directory `prefix`, by image path; nothing
 * is written. A file whose bytes a boot file shares is in a boot pack, which the guest already
 * holds, so the caller reads a missing path from the image's folder.
 */
export async function readBrowserLateImageFiles(
  profile: Pick<BrowserRuntimeProfile, "imageVersion" | "authority" | "packs">,
  group: "export",
  prefix: string,
  options: Readonly<{ host?: BrowserLateImageHost }> = {},
): Promise<Map<string, Uint8Array>> {
  const host = options.host ?? browserLateImageHost(profile);
  const files = new Map<string, Uint8Array>();
  for (const pack of profile.packs.filter((candidate) => candidate.late === group)) {
    const { entries, payload } = await packContent(host, pack, profile.authority.timeouts.probeMs);
    for (const entry of entries)
      for (const path of entry.paths)
        if (path.startsWith(`${prefix}/`))
          files.set(path, payload.subarray(entry.offset, entry.offset + entry.size));
  }
  return files;
}

interface PackEntry {
  readonly paths: readonly string[];
  readonly offset: number;
  readonly size: number;
}

/** Validate directory bounds and canonical paths before writing any files from this pack. */
function packDirectory(content: Uint8Array): {
  entries: readonly PackEntry[];
  payload: Uint8Array;
} {
  try {
    if (content.byteLength < 4) throw new Error("missing directory");
    const length = new DataView(content.buffer, content.byteOffset, content.byteLength).getUint32(
      0,
      true,
    );
    if (length > content.byteLength - 4) throw new Error("invalid directory size");
    const entries: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(content.subarray(4, 4 + length)),
    );
    const payload = content.subarray(4 + length);
    if (!Array.isArray(entries) || entries.length === 0) throw new Error("invalid directory");
    const paths = new Set<string>();
    let offset = 0;
    for (const entry of entries as PackEntry[]) {
      if (
        !Array.isArray(entry.paths) ||
        entry.paths.length === 0 ||
        !Number.isSafeInteger(entry.offset) ||
        entry.offset !== offset ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0 ||
        entry.offset + entry.size > payload.byteLength
      ) {
        throw new Error("invalid entry bounds");
      }
      for (const path of entry.paths) {
        if (
          typeof path !== "string" ||
          // oxlint-disable-next-line eslint/no-control-regex -- rejects control characters in asset paths
          /[\\\u0000-\u001f\u007f]/u.test(path) ||
          /(?:^|\/)\.{0,2}(?:\/|$)/u.test(path) ||
          paths.has(path)
        ) {
          throw new Error("invalid entry path");
        }
        paths.add(path);
      }
      offset += entry.size;
    }
    if (offset !== payload.byteLength) throw new Error("incomplete payload");
    for (const path of paths) {
      const parts = path.split("/");
      while (parts.length > 1) {
        parts.pop();
        if (paths.has(parts.join("/"))) throw new Error("file-directory collision");
      }
    }
    return { entries: entries as PackEntry[], payload };
  } catch {
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  }
}

async function packContent(
  host: BrowserLateImageHost,
  pack: BrowserRuntimePack,
  timeoutMs: number,
): Promise<ReturnType<typeof packDirectory>> {
  let content: Uint8Array;
  try {
    content = await host.fetchPack(pack.path, timeoutMs);
  } catch {
    throw new BrowserRuntimeProfileError("boot-config-unreadable");
  }
  if (content.byteLength !== pack.rawSize)
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  return packDirectory(content);
}

interface HostGlobals {
  readonly Worker: typeof Worker;
  readonly location: { readonly href: string };
}

/** The image worker controls this bridge even when the blob guest is uncontrolled. */
function browserLateImageHost(
  profile: Pick<BrowserRuntimeProfile, "imageVersion">,
): BrowserLateImageHost {
  const browser = (globalThis as unknown as { readonly self?: HostGlobals }).self;
  if (typeof browser?.Worker !== "function" || typeof browser.location?.href !== "string") {
    throw new BrowserRuntimeProfileError("boot-config-unreadable");
  }
  return {
    async fetchPack(path, timeoutMs) {
      return new Promise<Uint8Array>((resolve, reject) => {
        const worker = new browser.Worker(
          browserImageUrl(profile, "host/image-pack-worker.js", browser.location.href),
          { type: "module" },
        );
        const finish = (bytes?: ArrayBuffer, error?: Error): void => {
          clearTimeout(timer);
          worker.terminate();
          if (error !== undefined) reject(error);
          else resolve(new Uint8Array(bytes!));
        };
        const timer = setTimeout(
          () => finish(undefined, new Error("image pack reply timed out")),
          timeoutMs,
        );
        worker.onmessage = (event: MessageEvent<{ bytes?: ArrayBuffer; error?: string }>) => {
          const reply = event.data;
          if (typeof reply?.error === "string") finish(undefined, new Error(reply.error));
          else if (reply?.bytes === undefined)
            finish(undefined, new Error("invalid image pack reply"));
          else finish(reply.bytes);
        };
        worker.onmessageerror = () => finish(undefined, new Error("unreadable image pack reply"));
        worker.onerror = () => finish(undefined, new Error("image pack bridge failed"));
        try {
          worker.postMessage({ path });
        } catch (error) {
          finish(undefined, error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
  };
}
