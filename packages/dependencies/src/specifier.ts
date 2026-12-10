/**
 * The declared-specifier rule: which `package.json` specifiers Karst accepts. It imports nothing
 * at run time, so request contracts (the `dependency_*` tools, Helm) check a range with the same
 * rule the lockfile model applies (KST_DEPENDENCY_SOURCE_UNSUPPORTED).
 */
import type { DependencySourceReason } from "./diagnostics.js";

/** The `karst` dependency of a project created from a local release archive. */
export const LOCAL_KARST_RELEASE_SPECIFIER = "file:.karst-release/karst.tgz";
/** The `karst` dependency of a native export, on the release's runtime-only archive it embeds. */
export const LOCAL_KARST_RUNTIME_SPECIFIER = "file:.karst-release/karst-runtime.tgz";

/**
 * Why a declared specifier is unsupported, or null for a registry range or an `https:` tarball
 * URL (whose lock entry must record an integrity, `unsupportedArchive`).
 */
export function unsupportedSource(name: string, specifier: string): DependencySourceReason | null {
  if (
    name === "karst" &&
    (specifier === LOCAL_KARST_RELEASE_SPECIFIER || specifier === LOCAL_KARST_RUNTIME_SPECIFIER)
  )
    return null;
  if (specifier.startsWith("npm:")) return "npm-alias";
  if (/^(?:file:|link:|portal:|workspace:|\.{0,2}\/|~\/)/u.test(specifier)) return "local";
  if (
    /^(?:git\+|git:|git@|github:|gitlab:|bitbucket:|gist:)/u.test(specifier) ||
    /^https?:\/\/\S+\.git(?:#\S*)?$/u.test(specifier) ||
    /^[\w.-]+\/[\w.-]+(?:#\S*)?$/u.test(specifier)
  ) {
    return "git";
  }
  if (specifier.startsWith("http:")) return "http";
  return null;
}

/** Whether a supported specifier names an `https:` tarball rather than a registry range. */
export const isTarballUrl = (specifier: string): boolean => specifier.startsWith("https://");
