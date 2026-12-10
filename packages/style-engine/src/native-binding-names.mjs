/**
 * Shared exact native-binding selector for CSS-entry v2.
 * Production installed-authority projection and the release gate import this module.
 * No gnu↔musl or other-OS fallback; wasm32-wasi is never selected.
 */
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

export const NATIVE_SELECTION_POLICY_VERSION = "style-native-selection-v2";

export class NativeBindingSelectionError extends Error {
  constructor(message) {
    super(`KST_STYLE_COMPILER_PIN_MISMATCH: ${message}`);
    this.name = "NativeBindingSelectionError";
    this.code = "KST_STYLE_COMPILER_PIN_MISMATCH";
    this.fault = "system";
  }
}

function isFileMusl(f) {
  return typeof f === "string" && (f.includes("libc.musl-") || f.includes("ld-musl-"));
}

function isMuslFromFilesystem() {
  try {
    return readFileSync("/usr/bin/ldd", "utf8").includes("musl");
  } catch {
    return null;
  }
}

function isMuslFromReport() {
  let report = null;
  if (typeof process.report?.getReport === "function") {
    process.report.excludeNetwork = true;
    report = process.report.getReport();
  }
  if (!report) return null;
  if (report.header && report.header.glibcVersionRuntime) return false;
  if (Array.isArray(report.sharedObjects) && report.sharedObjects.some(isFileMusl)) {
    return true;
  }
  return false;
}

function isMuslFromChildProcess() {
  try {
    return execSync("ldd --version", { encoding: "utf8" }).includes("musl");
  } catch {
    return null;
  }
}

/** Wrapper-equivalent musl detection used by pinned Oxide 4.3.2, without its gnu fallback. */
export function isMusl() {
  if (process.platform !== "linux") return false;
  let musl = isMuslFromFilesystem();
  if (musl === null) musl = isMuslFromReport();
  if (musl === null) musl = isMuslFromChildProcess();
  return musl;
}

export function detectLinuxLibc() {
  if (process.platform !== "linux") return null;
  const musl = isMusl();
  if (musl === true) return "musl";
  if (musl === false) return "gnu";
  return null;
}

function linuxLibcSuffix(role, arch, libc) {
  if (arch === "arm") {
    if (libc === "gnu") return "gnueabihf";
    if (libc === "musl") {
      if (role === "lightningcss") {
        throw new NativeBindingSelectionError(
          `unsupported Lightning CSS native platform linux/${arch}/${libc}`,
        );
      }
      return "musleabihf";
    }
  }
  return libc;
}

const LINUX_ARCH = new Set(["x64", "arm64", "arm"]);
const DARWIN_ARCH = new Set(["x64", "arm64"]);
const WIN32_ARCH = new Set(["x64", "arm64"]);

/**
 * @param {"oxide" | "lightningcss"} role
 * @param {{ platform: string, arch: string, libc: "gnu" | "musl" | null }} host
 */
export function exactNativeBindingName(role, host) {
  if (role !== "oxide" && role !== "lightningcss") {
    throw new NativeBindingSelectionError(`unsupported native role ${String(role)}`);
  }
  const platform = host?.platform;
  const arch = host?.arch;
  const libc = host?.libc ?? null;
  const prefix = role === "oxide" ? "@tailwindcss/oxide" : "lightningcss";

  if (platform === "wasi" || arch === "wasm32") {
    throw new NativeBindingSelectionError(
      `unsupported ${role} native platform ${platform}/${arch}`,
    );
  }

  if (platform === "linux") {
    if (!LINUX_ARCH.has(arch) || (libc !== "gnu" && libc !== "musl")) {
      throw new NativeBindingSelectionError(
        `unsupported ${role} native platform linux/${arch}/${libc ?? "unknown"}`,
      );
    }
    return `${prefix}-linux-${arch}-${linuxLibcSuffix(role, arch, libc)}`;
  }
  if (platform === "darwin") {
    if (!DARWIN_ARCH.has(arch)) {
      throw new NativeBindingSelectionError(`unsupported ${role} native platform darwin/${arch}`);
    }
    return `${prefix}-darwin-${arch}`;
  }
  if (platform === "win32") {
    if (!WIN32_ARCH.has(arch)) {
      throw new NativeBindingSelectionError(`unsupported ${role} native platform win32/${arch}`);
    }
    return `${prefix}-win32-${arch}-msvc`;
  }
  if (platform === "android") {
    if (arch !== "arm64") {
      throw new NativeBindingSelectionError(`unsupported ${role} native platform android/${arch}`);
    }
    return `${prefix}-android-arm64`;
  }
  if (platform === "freebsd") {
    if (arch !== "x64") {
      throw new NativeBindingSelectionError(`unsupported ${role} native platform freebsd/${arch}`);
    }
    return `${prefix}-freebsd-x64`;
  }
  throw new NativeBindingSelectionError(
    `unsupported ${role} native platform ${String(platform)}/${String(arch)}`,
  );
}

export function hostNativeBindingName(role, processLike = process) {
  const platform = processLike.platform;
  const arch = processLike.arch;
  const libc = platform === "linux" ? detectLinuxLibc() : null;
  return exactNativeBindingName(role, { platform, arch, libc });
}
