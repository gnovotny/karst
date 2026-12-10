/**
 * The host image's asset path grammar, one rule for admission and the host. A path is
 * slash-separated segments of lower-case ASCII letters, digits, `.`, `_` and `-`, each starting
 * with a letter or digit, so it holds no `..`, leading `/`, empty segment, upper case or space. The
 * gate refuses a `public/` file whose path under `public/` fails it (KST_PUBLIC_ASSET_PATH_INVALID),
 * since the host serves it as `project-assets/<path>`. Browser-safe: admission runs inside the
 * browser profile too.
 */
const ASSET_PATH_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/;

export function isHostAssetPathV1(path: string): boolean {
  return ASSET_PATH_RE.test(path);
}
