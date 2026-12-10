import { isCanonicalId, hashCanonicalId } from "@karst/crypto";
import { releaseModuleUrl } from "@karst/atlas";
import type { ClientLibraryModule } from "@karst/client-compiler/source-only";
import { retainVerifiedEmittedModuleV1 } from "@karst/client-compiler/session-compile";
import { projectPublicationHeld } from "./diagnostics.js";
import { retainOwnedPublicationJson } from "./publication-receipt.js";
import type { InstalledKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import { retainedInstalledKarstRuntimeFileBytesV1 } from "./installed-runtime-authority.js";

const REQUIRED_FILES = Object.freeze([
  "boot-guard.js",
  "client-library.json",
  "index.html",
  "shell.css",
  "shell.js",
]);
const retainedRuntimeInputs = new WeakMap<
  InstalledKarstRuntimeAuthority,
  Promise<FrozenProjectRuntimeInputs>
>();

export interface FrozenBrowserShellAssets {
  readonly indexHtml: string;
  readonly shellJs: string;
  readonly bootGuardJs: string;
  readonly shellCss: string;
}

export interface FrozenProjectRuntimeInputs {
  readonly installedGraphIdentity: `b3:${string}`;
  readonly library: ClientLibraryModule;
  readonly browserShell: FrozenBrowserShellAssets;
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError(`${at} has an invalid shape`);
  }
  return value as Record<string, unknown>;
}

/**
 * The module a frozen file records. The file's manifest digest covers every byte of `value`, so
 * its base64 text is the build's own encoding and its claimed hash is the one the build hashed
 * from these bytes; neither is checked again.
 */
async function verifyModule(value: unknown, label: string): Promise<ClientLibraryModule> {
  const record = exactRecord(value, ["hash", "url", "bytesBase64", "mapBase64", "exports"], label);
  if (
    typeof record.hash !== "string" ||
    !isCanonicalId("b3:", record.hash) ||
    typeof record.bytesBase64 !== "string" ||
    typeof record.mapBase64 !== "string" ||
    !Array.isArray(record.exports) ||
    !record.exports.every((name) => typeof name === "string")
  ) {
    throw new TypeError(`${label} module identity is invalid`);
  }
  const exports = Object.freeze([...(record.exports as string[])]);
  const url = releaseModuleUrl(record.hash);
  if (record.url !== url) throw new TypeError(`${label}.url does not match content identity`);
  const bytes = Uint8Array.from(Buffer.from(record.bytesBase64, "base64"));
  const map = Uint8Array.from(Buffer.from(record.mapBase64, "base64"));
  // The bytes are a private copy of manifest-verified bytes. Readers of the getter get their own
  // copy; trusted readers that never write share it (`verifiedEmittedModuleBytesV1`).
  const module: ClientLibraryModule = Object.freeze({
    hash: record.hash,
    url,
    exports,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    get map() {
      return Uint8Array.from(map);
    },
  });
  retainVerifiedEmittedModuleV1(module, bytes);
  return module;
}

async function loadVerified(
  authority: InstalledKarstRuntimeAuthority,
): Promise<FrozenProjectRuntimeInputs> {
  const read = (name: string): Uint8Array =>
    retainedInstalledKarstRuntimeFileBytesV1(authority, `frozen/${name}`);
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const manifest = exactRecord(
    JSON.parse(utf8.decode(read("frozen-manifest.json"))) as unknown,
    ["revision", "files"],
    "frozen manifest",
  );
  if (manifest.revision !== 1) throw new TypeError("frozen manifest revision is unsupported");
  const fileDigests = exactRecord(manifest.files, REQUIRED_FILES, "frozen manifest files");
  const contents = new Map<string, string>();
  for (const name of REQUIRED_FILES) {
    const digest = fileDigests[name];
    if (typeof digest !== "string" || !isCanonicalId("b3:", digest))
      throw new TypeError(`frozen ${name} digest is invalid`);
    // The digest covers the bytes read, so they are hashed before they are decoded.
    const bytes = read(name);
    if (hashCanonicalId("b3:", bytes) !== digest) {
      throw new TypeError(`frozen ${name} content does not match its manifest`);
    }
    contents.set(name, utf8.decode(bytes));
  }
  const library = await verifyModule(
    JSON.parse(contents.get("client-library.json")!) as unknown,
    "client-library",
  );
  const shellCss = contents.get("shell.css")!;
  if (shellCss.trim().length === 0) throw new TypeError("frozen shell.css is linked but empty");
  return Object.freeze({
    installedGraphIdentity: authority.installedGraphIdentity,
    library,
    // One frozen record per load: its canonical text, and so its publication digest, is computed
    // once and reused by every publication of the session.
    browserShell: retainOwnedPublicationJson(
      Object.freeze({
        indexHtml: contents.get("index.html")!,
        shellJs: contents.get("shell.js")!,
        bootGuardJs: contents.get("boot-guard.js")!,
        shellCss,
      }),
    ),
  });
}

function copyRuntimeInputs(inputs: FrozenProjectRuntimeInputs): FrozenProjectRuntimeInputs {
  return Object.freeze({
    installedGraphIdentity: inputs.installedGraphIdentity,
    library: inputs.library,
    browserShell: inputs.browserShell,
  });
}

/** Load only build-copied, manifest-verified runtime inputs. */
export async function loadFrozenProjectRuntimeInputs(
  authority: InstalledKarstRuntimeAuthority,
): Promise<FrozenProjectRuntimeInputs> {
  const retained = retainedRuntimeInputs.get(authority);
  if (retained !== undefined) return copyRuntimeInputs(await retained);
  const loading = loadVerified(authority);
  retainedRuntimeInputs.set(authority, loading);
  try {
    return copyRuntimeInputs(await loading);
  } catch (error) {
    retainedRuntimeInputs.delete(authority);
    throw projectPublicationHeld(
      "project-service frozen runtime inputs are absent or corrupt",
      error,
    );
  }
}
