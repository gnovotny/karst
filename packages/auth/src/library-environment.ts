// better-auth reads these from `process.env`, some of them on every request, and they override the
// fixed settings: a URL pins the base URL so a same-origin request answers 403, and
// `BETTER_AUTH_TRUSTED_ORIGINS` admits a foreign origin (`getBaseURL`, `getTrustedOrigins`).

const LIBRARY_ENVIRONMENT_PREFIX = "BETTER_AUTH_";
const LIBRARY_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set([
  "NEXT_PUBLIC_BETTER_AUTH_URL",
  "PUBLIC_BETTER_AUTH_URL",
  "NUXT_PUBLIC_BETTER_AUTH_URL",
  "NUXT_PUBLIC_AUTH_URL",
  "BASE_URL",
]);

function isLibraryEnvironmentName(name: string): boolean {
  return name.startsWith(LIBRARY_ENVIRONMENT_PREFIX) || LIBRARY_ENVIRONMENT_NAMES.has(name);
}

/**
 * Removes those names from this thread's `process.env`, before the library is imported. `NODE_ENV`
 * stays: other code reads it, and every library decision it drives has an explicit setting
 * (`projectAuthOptions`).
 */
export function stripLibraryEnvironment(): void {
  for (const name of Object.keys(process.env)) {
    if (isLibraryEnvironmentName(name)) delete process.env[name];
  }
}

/**
 * A copy of `environment` without those names. With auth enabled, the service builds a host child's
 * inherited environment and the pages' public environment from this, whichever thread it runs on
 * and whether or not that thread's `process.env` was stripped.
 */
export function withoutLibraryEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => !isLibraryEnvironmentName(name)),
  );
}
