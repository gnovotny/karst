/**
 * A release's resolution cutoff (`release-metadata.json` `resolutionCutoff`): the time release
 * assembly ran. Every npm install Karst runs for the release resolves only versions published at
 * or before it, so a version published after the release was built and tested (a half-published
 * package set, say) never enters an install. pnpm installs take pnpm's own default release age
 * instead (one day), which already keeps such a publish out.
 */
export function resolutionCutoffOf(value: unknown): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
    throw new Error("release metadata has no valid resolution cutoff");
  return value;
}

export interface ExemptPackage {
  readonly name: string;
  readonly version: string;
}

/** A package's publish time on the registry an install reads (ISO); throws without one. */
export type PublishTime = (row: ExemptPackage) => Promise<string>;

/** The `ProcessRunner` subset the npm lookups use (`create.ts`). */
interface NpmRunner {
  run(
    command: string,
    args: readonly string[],
    cwd: string,
    environment?: NodeJS.ProcessEnv,
    options?: { readonly quiet?: boolean },
  ): Promise<{ readonly exitCode: number; readonly stdout?: string }>;
}

/**
 * Publish times from `npm view <name>@<version> time --json` run in `cwd` with `environment`, so
 * the project's own npm config (registry, proxy, CA, auth) applies as it does to the install.
 */
export function npmPublishTime(
  runner: NpmRunner,
  cwd: string,
  environment: NodeJS.ProcessEnv,
): PublishTime {
  return async ({ name, version }) => {
    const spec = `${name}@${version}`;
    const result = await runner.run("npm", ["view", spec, "time", "--json"], cwd, environment, {
      quiet: true,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout ?? "");
    } catch {
      parsed = undefined;
    }
    // Under some configurations npm wraps a single version's view in an array.
    if (Array.isArray(parsed) && parsed.length === 1) parsed = parsed[0];
    const view = (parsed ?? {}) as {
      error?: { code?: unknown; summary?: unknown };
      [version: string]: unknown;
    };
    if (result.exitCode !== 0) {
      // npm reports the failure (auth, network, not found) as JSON on stdout.
      const cause = [view.error?.code, view.error?.summary].filter(
        (part) => typeof part === "string",
      );
      throw new Error(
        `npm view ${spec} time failed with exit code ${result.exitCode}${cause.length === 0 ? "" : `: ${cause.join(" ")}`}`,
      );
    }
    const time = view[version];
    if (typeof time !== "string" || !Number.isFinite(Date.parse(time)))
      throw new Error(`the registry has no publish time for ${spec}`);
    return time;
  };
}

/** npm's own bound on publish times as its config sets it: `before` (ms), `min-release-age` (days). */
export interface NpmConfiguredBound {
  readonly before?: number;
  readonly days?: number;
}

/**
 * npm's configured `before` and `min-release-age` in `cwd` with `environment`, from one
 * `npm config get`. npm sets neither by default and prints `null` (an npm without
 * `min-release-age` prints `undefined`).
 */
export function npmConfiguredBound(
  runner: NpmRunner,
  cwd: string,
  environment: NodeJS.ProcessEnv,
): () => Promise<NpmConfiguredBound> {
  return async () => {
    const args = ["config", "get", "before", "min-release-age"];
    const result = await runner.run("npm", args, cwd, environment, { quiet: true });
    const values = new Map(
      (result.stdout ?? "").split("\n").flatMap((line) => {
        const at = line.indexOf("=");
        return at < 0 ? [] : [[line.slice(0, at).trim(), line.slice(at + 1).trim()] as const];
      }),
    );
    const unset = (value: string | undefined) => value === "null" || value === "undefined";
    const before = values.get("before");
    const days = values.get("min-release-age");
    if (
      result.exitCode !== 0 ||
      before === undefined ||
      days === undefined ||
      !(unset(before) || Number.isFinite(Date.parse(before))) ||
      !(unset(days) || /^\d+(?:\.\d+)?$/u.test(days))
    )
      throw new Error(
        `npm config get before min-release-age gave ${JSON.stringify(result.stdout ?? "")} with exit code ${result.exitCode}`,
      );
    return {
      ...(unset(before) ? {} : { before: Date.parse(before) }),
      ...(unset(days) ? {} : { days: Number(days) }),
    };
  };
}

/** How npm's own policy is read for a cutoff. */
export interface NpmPolicy {
  readonly publishTime?: PublishTime;
  /** Default: nothing configured, as npm's. */
  readonly configured?: () => Promise<NpmConfiguredBound>;
}

/**
 * The environment entries that bound a package manager child to the release's `cutoff`: npm's
 * `before`, an instant, which keeps a lockfile's entries. Only the child gets it: a project's own
 * config files hold no cutoff, so the user's later installs resolve normally. `exempt` names
 * packages published after the cutoff that the install still needs, a registry `karst` (published
 * after it is built); npm cannot exempt a package, so its cutoff moves to the latest one's publish
 * time (`publishTime`). The child's `before` replaces a configured `before` and `min-release-age`,
 * so it is at most either (`configured`): the cutoff only tightens npm's own policy.
 *
 * pnpm gets nothing: its default `minimumReleaseAge` (1440 minutes in pnpm 11 and 12) already
 * keeps an in-flight publish out, and a cutoff younger than that would loosen it, locking
 * versions every later plain pnpm install in the project refuses.
 */
export async function releaseResolutionEnvironment(
  manager: "npm" | "pnpm",
  cutoff: string | undefined,
  exempt: readonly ExemptPackage[] = [],
  policy: NpmPolicy = {},
  now = Date.now(),
): Promise<Record<string, string>> {
  if (cutoff === undefined || manager === "pnpm") return {};
  let before = Date.parse(cutoff);
  for (const row of exempt) {
    if (policy.publishTime === undefined)
      throw new Error(`npm cannot exempt ${row.name}@${row.version} without its publish time`);
    before = Math.max(before, Date.parse(await policy.publishTime(row)));
  }
  const configured = (await policy.configured?.()) ?? {};
  if (configured.before !== undefined) before = Math.min(before, configured.before);
  if (configured.days !== undefined) before = Math.min(before, now - configured.days * 86_400_000);
  return { npm_config_before: new Date(before).toISOString() };
}
