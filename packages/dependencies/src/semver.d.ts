// The part of `semver` 7 the installer uses; the package ships no declarations and the repository
// does not install `@types/semver`.
declare module "semver" {
  interface Options {
    readonly loose?: boolean;
    readonly includePrerelease?: boolean;
  }
  const semver: {
    valid(version: string, options?: Options): string | null;
    validRange(range: string, options?: Options): string | null;
    satisfies(version: string, range: string, options?: Options): boolean;
    intersects(left: string, right: string, options?: Options): boolean;
    maxSatisfying(versions: readonly string[], range: string, options?: Options): string | null;
  };
  export default semver;
}
