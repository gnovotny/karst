import type { RouteEntry, VersionArtifact } from "./artifact.js";

/** Static bindings and admitted compiled DB effects select the existing DB port.
 * This is only port selection: each packet still needs its exact image, table,
 * operation and read/write envelope authorization.
 */
export function routeUsesDatabase(
  route: RouteEntry,
  serverTableEntities: Readonly<Record<string, string>> | undefined,
): boolean {
  if (route.capabilityImports?.some((binding) => binding.path[0] === "db")) return true;
  if (route.handler.kind !== "module") return false;
  const entities = Object.values(serverTableEntities ?? {});
  return route.envelope.effects.some(
    (effect) =>
      (effect.kind === "reads" || effect.kind === "writes") &&
      (effect.subject === "db.*" ||
        entities.some(
          (entity) => effect.subject === entity || effect.subject.startsWith(`${entity}.`),
        )),
  );
}

/** The declared entities a route may write; insert preparation covers exactly these. */
export function routeShapeEntities(
  route: RouteEntry,
  serverTableEntities: Readonly<Record<string, string>> | undefined,
): readonly string[] {
  const entities = new Set<string>();
  for (const effect of route.envelope.effects) {
    if (effect.kind !== "writes") continue;
    if (effect.subject === "db.*") {
      // Dynamic collection names retain a broad admitted effect, but inserts
      // still use only the exact image's selected collection contexts.
      for (const entity of Object.values(serverTableEntities ?? {})) entities.add(entity);
      continue;
    }
    if (
      effect.subject === "storage" ||
      effect.subject.endsWith(".*") ||
      effect.subject.startsWith("ctx.") ||
      effect.subject.startsWith("env.") ||
      effect.subject.startsWith("module:")
    )
      continue;
    entities.add(effect.subject.split(".", 1)[0]!);
  }
  return Object.freeze([...entities].sort());
}

/**
 * Whether a server preview serves a route's reads through its views (`server-operation-runtime.ts`):
 * it reads project data (the database, or storage metadata) and effects analysis shows it writes
 * nothing but module state and grants no upload, which a preview refuses KST_PREVIEW_BLOCKS_UPLOAD_GRANT. Under
 * `admission.effectsAnalysis: false` no route does, since every route holds every capability. This
 * only picks the path: the read-only preview transaction and the Worker's query mode keep a write out.
 * Security triage FILE / COMMENT: a route that passes may still call out (`fetch`, a foreign module)
 * after its reads, now with rows in the unsaved candidate's shape; accepted for disposable dogfood.
 */
export function routeReadsInPreview(
  route: RouteEntry,
  artifact: Pick<VersionArtifact, "effectsAnalysis" | "serverTableEntities">,
): boolean {
  if (!routeWritesNothing(route, artifact)) return false;
  return (
    routeUsesDatabase(route, artifact.serverTableEntities) ||
    route.envelope.effects.some((effect) => effect.kind === "reads" && effect.subject === "storage")
  );
}

/**
 * Whether effects analysis shows a route writes nothing but module state and grants no upload:
 * a read-only server function, which a partial component preview lets run. Under
 * `admission.effectsAnalysis: false` no route does.
 */
export function routeWritesNothing(
  route: RouteEntry,
  artifact: Pick<VersionArtifact, "effectsAnalysis">,
): boolean {
  return (
    artifact.effectsAnalysis !== false &&
    !route.envelope.effects.some(
      (effect) =>
        (effect.kind === "writes" && !effect.subject.startsWith("module:")) ||
        (effect.kind === "calls" && effect.subject === "storage.grantUpload"),
    )
  );
}

/** Whether a route may write the database, so it needs insert preparation contexts. */
export function routeMayWriteDatabase(
  route: RouteEntry,
  serverTableEntities: Readonly<Record<string, string>> | undefined,
): boolean {
  return (
    routeShapeEntities(route, serverTableEntities).length > 0 ||
    (routeUsesDatabase(route, serverTableEntities) &&
      route.envelope.effects.some(
        (effect) => effect.kind === "writes" && effect.subject === "db.*",
      ))
  );
}
