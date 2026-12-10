import { BROWSER_IMAGE_BASE } from "./browser-layout.js";
const decoder = new TextDecoder("utf-8", { fatal: true });
const VERSION = /^[0-9a-f]{64}$/;
const LATE_GROUPS = new Set(["agent", "pglite", "host", "export"]);

/** Same coded system fault as the service process's retained browser profile. */
export class BrowserImageError extends Error {
  constructor(reason) {
    super(`KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: browser runtime profile ${reason}`);
    this.name = "BrowserImageError";
    this.code = "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID";
    this.fault = "system";
    this.params = Object.freeze({ component: "browser-runtime-profile", reason });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

/**
 * Marks `error` as a file of the image that did not answer: an HTTP error status or no response.
 * Right after a redeploy that is version skew, which a reload outlasts (`imageFileUnavailable`).
 */
export function unavailableImageFile(error) {
  error.imageFileUnavailable = true;
  return error;
}

/**
 * True when a start failed because a file of its image did not answer. For a few seconds after a
 * redeploy, Cloudflare answers one tab's requests from both Worker versions, so the page config
 * can name an image whose files reach the other version, which has none of them (404).
 */
export function imageFileUnavailable(error) {
  return error?.imageFileUnavailable === true || error?.params?.reason === "pack-unreadable";
}

function validPath(path) {
  return (
    typeof path === "string" &&
    // oxlint-disable-next-line eslint/no-control-regex -- an image path may not contain control characters
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export function parseBootConfig(bytes, expectedVersion) {
  let boot;
  try {
    boot = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new BrowserImageError("boot-invalid");
  }
  if (
    !VERSION.test(expectedVersion) ||
    boot?.version !== expectedVersion ||
    boot.authority?.profile !== "browser-runtime" ||
    !Array.isArray(boot.packs) ||
    boot.packs.length === 0
  ) {
    throw new BrowserImageError("boot-invalid");
  }
  const paths = new Set();
  for (const pack of boot.packs) {
    if (
      !validPath(pack?.path) ||
      !pack.path.startsWith("packs/") ||
      paths.has(pack.path) ||
      pack.encoding !== "zstd" ||
      !Number.isSafeInteger(pack.size) ||
      pack.size <= 0 ||
      !Number.isSafeInteger(pack.rawSize) ||
      pack.rawSize < 4 ||
      (pack.late !== undefined && !LATE_GROUPS.has(pack.late))
    )
      throw new BrowserImageError("boot-invalid");
    paths.add(pack.path);
  }
  return boot;
}

/** The archive directory belongs to the pack; offsets address its file payload. No hashes. */
export function parseImagePack(pack, raw) {
  if (!(raw instanceof Uint8Array) || raw.byteLength !== pack.rawSize || raw.byteLength < 4) {
    throw new BrowserImageError("pack-invalid");
  }
  const size = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
  const base = 4 + size;
  if (base > raw.byteLength) throw new BrowserImageError("pack-invalid");
  let entries;
  try {
    entries = JSON.parse(decoder.decode(raw.subarray(4, base)));
  } catch {
    throw new BrowserImageError("pack-invalid");
  }
  if (!Array.isArray(entries) || entries.length === 0) throw new BrowserImageError("pack-invalid");
  const files = new Map();
  let offset = 0;
  for (const entry of entries) {
    if (
      !Number.isSafeInteger(entry?.offset) ||
      entry.offset !== offset ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0 ||
      base + offset + entry.size > raw.byteLength ||
      !Array.isArray(entry.paths) ||
      entry.paths.length === 0
    )
      throw new BrowserImageError("pack-invalid");
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset + base + offset, entry.size);
    for (const path of entry.paths) {
      if (!validPath(path) || files.has(path)) throw new BrowserImageError("pack-invalid");
      files.set(path, bytes);
    }
    offset += entry.size;
  }
  if (base + offset !== raw.byteLength) throw new BrowserImageError("pack-invalid");
  for (const path of files.keys()) {
    const parts = path.split("/");
    while (parts.length > 1) {
      parts.pop();
      if (files.has(parts.join("/"))) throw new BrowserImageError("pack-invalid");
    }
  }
  return files;
}

/** Ready image bytes use views. Packs come from the HTTP cache; decoded bytes live only for this visit. */
export async function loadRuntimeImage(bootBytes, expectedVersion, readPack) {
  const boot = parseBootConfig(bootBytes, expectedVersion);
  const files = new Map();
  const pending = new Map();
  function load(pack) {
    let promise = pending.get(pack.path);
    if (promise === undefined) {
      promise = (async () => {
        const raw = await readPack(pack);
        return { raw, files: parseImagePack(pack, raw) };
      })();
      pending.set(pack.path, promise);
      promise.catch(() => pending.delete(pack.path));
    }
    return promise;
  }
  const packs = boot.packs.filter((pack) => pack.late === undefined);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, packs.length) }, async () => {
      for (;;) {
        const pack = packs[cursor++];
        if (pack === undefined) return;
        for (const [path, bytes] of (await load(pack)).files) {
          if (files.has(path)) throw new BrowserImageError("pack-invalid");
          files.set(path, bytes);
        }
      }
    }),
  );
  return {
    boot,
    bootBytes,
    version: expectedVersion,
    files,
    filesForPack: async (pack) => (await load(pack)).files,
  };
}

/**
 * A served pack is either its stored zstd frame (`size` bytes, decoded here by `decompress`) or, when
 * the server sent that frame as `Content-Encoding: zstd`, the archive the browser's network stack
 * already decoded off this thread (`rawSize` bytes). The bytes say which: a frame starts with the
 * zstd magic number, and an archive starts with its directory length, which is below `rawSize`.
 */
export function servedPacks(readFile, decompress) {
  return async (pack) => {
    let bytes;
    try {
      bytes = await readFile(pack.path);
    } catch {
      throw new BrowserImageError("pack-unreadable");
    }
    if (!(bytes instanceof Uint8Array)) throw new BrowserImageError("pack-invalid");
    if (!zstdFrame(bytes)) {
      if (bytes.byteLength !== pack.rawSize) throw new BrowserImageError("pack-invalid");
      return bytes;
    }
    if (bytes.byteLength !== pack.size) throw new BrowserImageError("pack-invalid");
    try {
      return await decompress(bytes);
    } catch {
      throw new BrowserImageError("pack-invalid");
    }
  };
}

const ZSTD_MAGIC = 0xfd2fb528;

export function zstdFrame(bytes) {
  return (
    bytes.byteLength >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === ZSTD_MAGIC
  );
}

export const FZSTD_PATH = "node_modules/fzstd/esm/index.mjs";

export function runtimeImageBase(version, imageBase = BROWSER_IMAGE_BASE, origin = location.href) {
  const base = new URL(imageBase, origin);
  if (
    !VERSION.test(version) ||
    base.origin !== new URL(origin).origin ||
    !base.pathname.endsWith("/") ||
    base.search ||
    base.hash
  ) {
    throw new BrowserImageError("boot-invalid");
  }
  return new URL(`${version}/`, base);
}

export async function fetchRuntimeImage(version, imageBase = BROWSER_IMAGE_BASE) {
  const base = runtimeImageBase(version, imageBase);
  const url = (path) => new URL(path.split("/").map(encodeURIComponent).join("/"), base);
  // Low priority: on a first visit the packs (tens of MB) would otherwise share the connection with
  // the launcher view's modules, stylesheets and font, which the static screen waits for.
  const read = async (path) => {
    const response = await fetch(url(path), { priority: "low" }).catch(() => undefined);
    if (!response?.ok) throw new BrowserImageError("pack-unreadable");
    return new Uint8Array(await response.arrayBuffer());
  };
  // Only a server that did not apply the zstd content coding leaves decoding to fzstd.
  let fzstd;
  const decompress = async (bytes) =>
    (await (fzstd ??= import(url(FZSTD_PATH).href))).decompress(bytes);
  return loadRuntimeImage(await read("boot.json"), version, servedPacks(read, decompress));
}
