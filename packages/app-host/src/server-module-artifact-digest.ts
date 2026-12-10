/**
 * Served server-module paths and route handler ids. This leaf stays dependency-light so
 * publication, host admission and the Worker runtime share one encoding without importing the
 * served layout.
 */

function encodeServerPathSegment(segment: string): string {
  if (/^[A-Za-z0-9_-]+$/u.test(segment)) return segment;
  return encodeURIComponent(segment);
}

/** A Worker generation's served descriptor files, inside its descriptor directory. */
export const SERVED_IMAGE_FILE = "served-image.json";
export const SERVED_ROUTES_FILE = "served-routes.json";

/** Exact served `.js` key for an already-admitted project source path. */
export function serverModuleOutputPathOf(sourcePath: string): string {
  const sourceSegments = sourcePath.split("/");
  const fileName = sourceSegments.pop() ?? "";
  const stem = fileName.replace(/\.(?:tsx?|mts|cts)$/u, "");
  return [
    ...sourceSegments.map(encodeServerPathSegment),
    `${encodeServerPathSegment(stem)}.js`,
  ].join("/");
}

/** Stable route binding within one server execution image. */
export function serverModuleRouteHandlerIdOf(sourcePath: string, exportName: string): string {
  return `nf:decl:${exportName}@${sourcePath}`;
}

/**
 * The source module a compiled route handler names: the path its id carries
 * (`serverModuleRouteHandlerIdOf`), when the handler's module is that source's output. An export
 * name holds no `@`, so the split after the prefix is exact. `undefined` when the id is in another
 * form (a hand-built image names no declaration).
 */
export function serverModuleRouteSourcePathOf(handler: {
  readonly module: string;
  readonly export: string;
  readonly id: string;
}): string | undefined {
  const prefix = serverModuleRouteHandlerIdOf("", handler.export);
  if (!handler.id.startsWith(prefix)) return undefined;
  const sourcePath = handler.id.slice(prefix.length);
  return serverModuleOutputPathOf(sourcePath) === handler.module ? sourcePath : undefined;
}
