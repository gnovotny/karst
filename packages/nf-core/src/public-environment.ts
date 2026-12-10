// Public environment variables: the names any module
// reads as `import.meta.env.PUBLIC_NAME`. Every consumer builds its view through
// `publicEnvironmentOf`, so the browser, server rendering and server code see the same names and
// never a name without the prefix.

/** The prefix that makes an environment variable public. */
export const PUBLIC_ENVIRONMENT_PREFIX = "PUBLIC_";

/**
 * The realm global holding the browser's public environment: a frozen `{ PUBLIC_*: string }`
 * object the project shell installs before the first revision import and client code reads.
 */
export const PUBLIC_ENVIRONMENT_GLOBAL = Symbol.for("karst.public-env.v1");

/**
 * The JavaScript expression compiled code evaluates for `import.meta.env`: client and SSR
 * declarations (client compiler) and esm server modules (publication) alike. It reads
 * {@link PUBLIC_ENVIRONMENT_GLOBAL}, which the browser shell installs from the document and the
 * server worker from its own environment; without it every read is `undefined`, never a throw.
 */
export const PUBLIC_ENVIRONMENT_READ = `(globalThis[Symbol.for(${JSON.stringify(PUBLIC_ENVIRONMENT_GLOBAL.description)})] ?? Object.freeze({}))`;

export function isPublicEnvironmentName(name: string): boolean {
  return name.startsWith(PUBLIC_ENVIRONMENT_PREFIX);
}

/** The frozen `PUBLIC_` subset of `environment`, with own data properties only. */
export function publicEnvironmentOf(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  for (const [name, value] of Object.entries(environment)) {
    if (isPublicEnvironmentName(name) && typeof value === "string") entries.push([name, value]);
  }
  // `fromEntries` defines own properties, so a name like `__proto__` cannot reach the prototype.
  return Object.freeze(Object.fromEntries(entries));
}
