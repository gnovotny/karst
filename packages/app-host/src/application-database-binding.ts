import { projectShape, type ShapeProjection } from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import {
  createApplicationPhysicalDatabaseBinder,
  createQuerySnapshotPhysicalDatabaseBinder,
  type ApplicationPhysicalDatabaseBinder,
  type ImageShapeRoster,
  type QuerySnapshotPhysicalDatabaseBinder,
} from "./physical-database.js";

interface ApplicationModulePacketAuthority {
  readonly serverTableEntities: Readonly<Record<string, string>>;
  readonly moduleAuthority: ApplicationPhysicalDatabaseBinder["moduleAuthority"];
}

export interface ApplicationDatabaseImageBinding {
  /** The one frozen canonical projection shared by binder and writer planner. */
  readonly projection: ShapeProjection;
  readonly binder: ApplicationPhysicalDatabaseBinder;
  /** Read-only sibling binder over the same projection and packet authority. */
  readonly snapshotBinder: QuerySnapshotPhysicalDatabaseBinder;
  /** Present only when the admitted artifact carried runtime packet reach authority. */
  readonly modulePackets?: ApplicationModulePacketAuthority;
}

export interface ApplicationDatabaseBindingFactories {
  readonly project: (entities: readonly EntityStatement[]) => ShapeProjection;
  readonly bind: typeof createApplicationPhysicalDatabaseBinder;
}

export interface ApplicationDatabaseBindingCache {
  readonly getOrCreate: (input: {
    readonly releaseImageId: ReleaseImageId;
    readonly entities: readonly EntityStatement[];
    readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
    /**
     * The image's shape content ids; writes refuse once activation changes one.
     * The serving host always supplies them; only fixtures without activation omit them.
     */
    readonly shapes?: ImageShapeRoster;
  }) => ApplicationDatabaseImageBinding;
  readonly get: (releaseImageId: ReleaseImageId) => ApplicationDatabaseImageBinding | undefined;
  readonly retire: (releaseImageId: ReleaseImageId) => void;
}

const IMAGE_BINDINGS = new WeakSet<object>();

/** Package-private provenance check for consumers that must share this exact image binding. */
export function readApplicationDatabaseImageBinding(
  value: unknown,
): ApplicationDatabaseImageBinding | undefined {
  return typeof value === "object" && value !== null && IMAGE_BINDINGS.has(value)
    ? (value as ApplicationDatabaseImageBinding)
    : undefined;
}

function stampImageBinding(
  binding: ApplicationDatabaseImageBinding,
): ApplicationDatabaseImageBinding {
  IMAGE_BINDINGS.add(binding);
  return binding;
}

const DEFAULT_FACTORIES: ApplicationDatabaseBindingFactories = Object.freeze({
  project: (entities: readonly EntityStatement[]) => projectShape(entities),
  bind: createApplicationPhysicalDatabaseBinder,
});

/**
 * Source-only ReleaseImage cache. Projection and binder construction happen
 * inside the memoized miss path, so repeated preparation cannot allocate and
 * discard a second schema graph for an already-live image.
 */
export function createApplicationDatabaseBindingCache(
  factories: ApplicationDatabaseBindingFactories = DEFAULT_FACTORIES,
): ApplicationDatabaseBindingCache {
  const bindings = new Map<ReleaseImageId, ApplicationDatabaseImageBinding>();
  return Object.freeze({
    getOrCreate(input: {
      readonly releaseImageId: ReleaseImageId;
      readonly entities: readonly EntityStatement[];
      readonly serverTableEntities: Readonly<Record<string, string>> | undefined;
      readonly shapes?: ImageShapeRoster;
    }): ApplicationDatabaseImageBinding {
      const existing = bindings.get(input.releaseImageId);
      if (existing !== undefined) return existing;

      const projection = factories.project(input.entities);
      const binding: ApplicationDatabaseImageBinding = stampImageBinding(
        input.serverTableEntities === undefined
          ? Object.freeze({
              projection,
              binder: factories.bind(projection, undefined, input.shapes),
              snapshotBinder: createQuerySnapshotPhysicalDatabaseBinder(
                projection,
                undefined,
                input.shapes,
              ),
            })
          : (() => {
              const binder = factories.bind(projection, input.serverTableEntities, input.shapes);
              return Object.freeze({
                projection,
                binder,
                snapshotBinder:
                  binder.moduleAuthority === undefined
                    ? createQuerySnapshotPhysicalDatabaseBinder(projection, undefined, input.shapes)
                    : createQuerySnapshotPhysicalDatabaseBinder(
                        projection,
                        binder.moduleAuthority,
                        input.shapes,
                      ),
                modulePackets: Object.freeze({
                  serverTableEntities: input.serverTableEntities,
                  moduleAuthority: binder.moduleAuthority,
                }),
              });
            })(),
      );
      bindings.set(input.releaseImageId, binding);
      return binding;
    },

    get(releaseImageId: ReleaseImageId): ApplicationDatabaseImageBinding | undefined {
      return bindings.get(releaseImageId);
    },

    retire(releaseImageId: ReleaseImageId): void {
      bindings.delete(releaseImageId);
    },
  });
}
