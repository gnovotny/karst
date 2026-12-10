/**
 * Program probe page (test-only, unserved).
 *
 * The harness bundles this file for one Chrome page. Program mounts run the
 * production adapter (`@karst/client-runtime/shared-client-adapter`) bound
 * to the one served Solid library module the native arm imports, so both arms
 * share one Solid runtime. The page decodes the issued NF record and
 * units, assembles the view by reference, qualifies each unit against the
 * served namespaces and composes the execution, as a program client host does.
 *
 * Known deviation (the program gate rerun replaces it): external links resolve
 * through the page's loaded application namespaces by module path
 * (`__PROBE.app[path]`), not an exact image binding.
 */
import {
  createClientInterpreterInstance,
  clientSolidWebOf,
  type EntryCounts,
  type ClientInterpreterFailure,
  type ClientInterpreterInstance,
  type TemplateCounts,
} from "@karst/client-runtime/shared-client-adapter";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  qualifyNfRecordForHost,
} from "@karst/nf-interpreter";
import { decodeNfRecordV1, decodeNfUnitV1, type DecodedNfUnitV1 } from "@karst/nf-core";
import type { NfRecordId } from "@karst/atlas";

import { PROBE_PROFILE } from "./qualify";

export type { EntryCounts, TemplateCounts } from "@karst/client-runtime/shared-client-adapter";

function refuse(detail: string): never {
  throw new Error(`program-probe: ${detail}`);
}

export interface ProbeMountSpec {
  readonly id: string;
  readonly arm: "native" | "program";
  readonly maxEntryDepth?: number;
}

export interface ProbeBootConfig {
  readonly libraryUrl: string;
  /** Application modules keyed by project path, in load order. */
  readonly appModules: readonly { readonly path: string; readonly url: string }[];
  readonly nativeUrl: string;
  readonly component: string;
  readonly wrapper?: { readonly module: string; readonly export: string };
  /** The issued NF record and its units as canonical JSON text; the page decodes and qualifies them. */
  readonly program: {
    readonly recordId: string;
    readonly record: string;
    readonly units: readonly string[];
  };
  readonly mounts: readonly ProbeMountSpec[];
}

/** A reported instance stop, as plain data. */
export interface ProbeFailure {
  readonly code: string;
  readonly reason: string;
  readonly params: unknown;
  readonly cause: {
    readonly name: unknown;
    readonly code: unknown;
    readonly message: unknown;
  } | null;
}

interface MountRecord {
  readonly arm: "native" | "program";
  readonly disposeRoot: () => void;
  readonly instance?: ClientInterpreterInstance;
  readonly failures: ProbeFailure[];
  disposed: boolean;
}

interface ProbePageApi {
  readonly app: Readonly<Record<string, Record<string, unknown>>>;
  readonly entries: (id: string) => EntryCounts | null;
  readonly templates: (id: string) => TemplateCounts | null;
  readonly failures: (id: string) => readonly ProbeFailure[];
  readonly dispose: (id: string) => void;
}

function failureData(failure: ClientInterpreterFailure): ProbeFailure {
  const cause = failure.cause as
    | { name?: unknown; code?: unknown; message?: unknown }
    | null
    | undefined;
  const repair = failure.diagnostic.repair as { readonly params?: unknown };
  return {
    code: failure.diagnostic.code,
    reason: failure.diagnostic.reason,
    params: repair.params,
    cause:
      cause === null || cause === undefined || typeof cause !== "object"
        ? null
        : { name: cause.name, code: cause.code, message: cause.message },
  };
}

export async function bootProbe(config: ProbeBootConfig): Promise<ProbePageApi> {
  const library = (await import(/* @vite-ignore */ config.libraryUrl)) as Record<string, unknown>;
  const bound = clientSolidWebOf(library);
  if (!bound.ok) refuse(`library namespace refused: ${JSON.stringify(bound.diagnostic)}`);
  const web = bound.web;
  const namespaces = new Map<string, Record<string, unknown>>([
    ["solid-js", library],
    ["@solidjs/web", library],
    ["@solidjs/signals", library],
  ]);
  for (const module of config.appModules) {
    namespaces.set(
      module.path,
      (await import(/* @vite-ignore */ module.url)) as Record<string, unknown>,
    );
  }
  const native = (await import(/* @vite-ignore */ config.nativeUrl)) as Record<string, unknown>;
  // Issuer bytes: keyed by the issuer's ids. A qualified execution is a
  // process-local brand, so the page composes its own over the units.
  const nfRecord = decodeNfRecordV1(JSON.parse(config.program.record) as object, {
    verify: "issuer",
  });
  const units = new Map<string, DecodedNfUnitV1>();
  for (const text of config.program.units) {
    const unit = decodeNfUnitV1(text, { verify: "issuer" });
    units.set(unit.unit.path, unit);
  }
  const admitted = admitNfRecordView({
    record: nfRecord,
    id: config.program.recordId as NfRecordId,
    units,
  });
  if (!admitted.ok) refuse(`Shared probe view refused: ${JSON.stringify(admitted.diagnostics)}`);
  const registry = createSharedHostBindingRegistry(
    nfRecord.hostBindings.map((binding) => {
      const namespace =
        namespaces.get(binding.specifier) ?? refuse(`no native namespace for ${binding.specifier}`);
      if (binding.exportName !== "*" && !Object.hasOwn(namespace, binding.exportName))
        refuse(`missing native export ${binding.exportName}`);
      return {
        binding,
        value: binding.exportName === "*" ? namespace : namespace[binding.exportName],
      };
    }),
    nfRecord.callGrants,
  );
  const qualified = qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: admitted.record,
    record: nfRecord,
    units,
    hostRegistry: registry,
  });
  if (!qualified.ok)
    refuse(`Shared probe qualification refused: ${JSON.stringify(qualified.diagnostics)}`);
  const execution = qualified.execution;
  const recordView = admittedNfClaimOwnerV1(admitted.record)!.view;
  const Wrapper =
    config.wrapper === undefined
      ? undefined
      : (namespaces.get(config.wrapper.module)?.[config.wrapper.export] ??
        refuse(`wrapper ${config.wrapper.module}#${config.wrapper.export} is missing`));

  const exportOf = (moduleKey: string, name: string): unknown => {
    const namespace = namespaces.get(moduleKey);
    if (namespace === undefined) refuse(`no loaded module for ${moduleKey}`);
    if (name === "*") return namespace;
    if (!(name in namespace)) refuse(`${moduleKey} has no export ${name}`);
    return namespace[name];
  };
  const environmentSlots = new Map(
    recordView.partition.environment.map((slot) => [slot.localSlot, slot]),
  );

  const mounts = new Map<string, MountRecord>();
  for (const spec of config.mounts) {
    const target =
      document.getElementById(`mount-${spec.id}`) ?? refuse(`no container for ${spec.id}`);
    const failures: ProbeFailure[] = [];
    let instance: ClientInterpreterInstance | undefined;
    if (spec.arm === "program") {
      const created = createClientInterpreterInstance({
        web,
        execution,
        hostRegistry: registry,
        view: recordView,
        profile: PROBE_PROFILE,
        identity: { activationId: `program:${spec.id}`, revisionId: "probe" },
        resolveEnvironment: (slot) => {
          const requirement =
            environmentSlots.get(slot) ?? refuse(`unknown environment slot ${slot}`);
          return exportOf(requirement.specifier, requirement.importedName);
        },
        resolveExternal: (slot) => exportOf(slot.target.partitionId, slot.exportName),
        onFailure: (failure) => {
          failures.push(failureData(failure));
        },
        ...(spec.maxEntryDepth === undefined ? {} : { maxEntryDepth: spec.maxEntryDepth }),
      });
      if (!created.ok)
        refuse(
          `program mount ${spec.id} failed to start: ${JSON.stringify(failureData(created.failure))}`,
        );
      instance = created.instance;
    }
    const program = instance;
    const NativeComp = native[config.component];
    if (program === undefined && typeof NativeComp !== "function")
      refuse(`native module has no component ${config.component}`);
    const view =
      program === undefined
        ? () => web.createComponent(NativeComp, {})
        : () => program.view(config.component);
    const disposeRoot = web.render(
      Wrapper === undefined
        ? view
        : () =>
            web.createComponent(Wrapper, {
              get children() {
                return view();
              },
            }),
      target,
    );
    mounts.set(spec.id, {
      arm: spec.arm,
      disposeRoot,
      ...(program ? { instance: program } : {}),
      failures,
      disposed: false,
    });
  }

  const record = (id: string): MountRecord => mounts.get(id) ?? refuse(`unknown mount ${id}`);
  return {
    app: Object.fromEntries(config.appModules.map((m) => [m.path, namespaces.get(m.path)!])),
    entries: (id) => {
      const instance = record(id).instance;
      return instance === undefined ? null : { ...instance.entries };
    },
    templates: (id) => {
      const instance = record(id).instance;
      return instance === undefined ? null : { ...instance.templates };
    },
    failures: (id) => [...record(id).failures],
    dispose: (id) => {
      const mount = record(id);
      if (mount.disposed) refuse(`mount ${id} is already disposed`);
      mount.disposed = true;
      mount.disposeRoot();
      mount.instance?.dispose();
    },
  };
}
