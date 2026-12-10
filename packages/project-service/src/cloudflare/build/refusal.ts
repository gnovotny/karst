/**
 * The tab build's refusals. A source form the build cannot build refuses
 * KST_CLOUDFLARE_BUILD_UNSUPPORTED naming the file and the form; a package the build reaches that
 * no source holds refuses KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE naming it. A failure of the
 * build's own machinery (a compiler pass, the bundler, its Worker) is KST_INTERNAL_FAULT, a system
 * fault: the export's tree compiled when it was accepted.
 */
import { CloudflareDeployError } from "../deploy-error.js";

export function buildUnsupported(
  file: string,
  form: string,
  detail: string,
): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
    "user",
    `The Cloudflare build cannot build ${form} in ${file}: ${detail}`,
    { id: "rewrite-for-cloudflare-build", params: { form, file } },
  );
}

/** `why`: what a source that should hold the package answered instead. */
export function packageUnavailable(
  name: string,
  version: string,
  why = "which it could not find",
): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE",
    "user",
    `The Cloudflare build needs ${name}@${version}, ${why}. Export the project with a SQLite database and build and deploy it with Node, as the Cloudflare section of its README says.`,
    { id: "deploy-with-node", params: { package: name, version } },
  );
}

/** `reason` is closed: `cloudflare-build` (a compiler pass or the bundler failed), `cloudflare-build-deadline`, `cloudflare-build-worker`. */
export function buildFault(
  reason: "cloudflare-build" | "cloudflare-build-deadline" | "cloudflare-build-worker",
  detail: string,
): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_INTERNAL_FAULT",
    "system",
    `The Cloudflare build failed inside Karst (${reason}): ${detail}`,
    { id: "report-system-fault", params: { reason } },
  );
}

/** Whether `error` is one of the build's coded refusals (passed through unchanged). */
export function isBuildRefusal(error: unknown): error is CloudflareDeployError {
  return error instanceof CloudflareDeployError;
}
