/**
 * Fixture: a real compiled UI project, published and admitted exactly as the host does, and
 * activated in a real module-executor Worker. No handwritten plan, module or render entry.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { build } from "esbuild";

import type { ReleaseImageId } from "@karst/atlas";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  buildPartitionedVersionArtifact,
  BOUNDED_SERVER_NF_PROFILE,
} from "../../authoring/src/publish.js";
import type { LibraryPartitionBarrels } from "../../client-compiler/src/compile/contracts.js";
import {
  compileUiProject,
  type CompiledUiProject,
  type UiSource,
} from "../../client-compiler/test/ui-render-fixture.js";
import census from "../../karst/release-input-census.json" with { type: "json" };
import {
  createDistManifest,
  projectExportServerBuildOptions,
} from "../../karst/scripts/assemble-release.mjs";
import { FsArtifactStore } from "../src/artifact-store.js";
import {
  ModuleExecutor,
  modulePackageSourcesFromEnvironment,
  type ModuleExecutionDisposition,
} from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  type AdmittedSelectedArtifact,
} from "../src/selected-artifact-admission.js";
import type { PinnedVersion } from "../src/serving-state.js";
import { uiBootstrapHydrationFor } from "../src/ui-bootstrap.js";
import type { UiBootstrapAttemptIdV1 } from "../src/ui-bootstrap-protocol.js";
import type {
  UiRenderPortV1,
  UiRenderRequestV1,
  UiRenderResultV1,
  UiRenderShellFactsV1,
} from "../src/ui-render-port.js";
import { hashCanonicalId } from "@karst/crypto";

export const UI_RENDER_TENANT = "tenant-ui-render";
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
/**
 * The artifact pins `buildUiArtifact` compiles with; operation-bearing images need them at
 * admission. Spelled unlike any authored name (`s3` is also a site id) so document secret scans stay exact.
 */
export const UI_RENDER_PINS = Object.freeze({
  programId: "ui-render-pin-program",
  activationId: "ui-render-pin-activation",
});

export interface OpenedUiImage {
  readonly compiled: CompiledUiProject;
  readonly executor: ModuleExecutor;
  readonly imageId: ReleaseImageId;
  readonly selected: AdmittedSelectedArtifact;
  readonly disposition: ModuleExecutionDisposition;
  readonly root: string;
  close(): Promise<void>;
}

/**
 * A package root holding the installed `karst` package an `helmRoot` image's server UI
 * module imports: the release's own `./helm` export conditions, its real server
 * variant build, and a browser entry that refuses to load on the server. The caller removes it.
 */
export async function installedHelmPackageRoot(): Promise<string> {
  const row = census.projectExports.find((candidate) => candidate.specifier === "karst/helm");
  if (row?.server === undefined) throw new Error("karst/helm server variant is absent");
  const exports = createDistManifest(census, "0".repeat(40), ["package.json"]).exports["./helm"]!;
  if (exports.node !== `./${row.server.output}`)
    throw new Error("karst/helm node condition is not the server variant");
  const packages = await mkdtemp(join(tmpdir(), "karst-ui-packages-helm-"));
  const karst = join(packages, "karst");
  await build({
    ...projectExportServerBuildOptions(census, row, join(karst, row.server.output)),
    write: true,
  });
  await mkdir(join(karst, dirname(row.output)), { recursive: true });
  await writeFile(
    join(karst, row.output),
    'throw new Error("browser karst/helm loaded on the server");\n',
  );
  await writeFile(
    join(karst, "package.json"),
    JSON.stringify({
      name: "karst",
      version: "0.0.0",
      type: "module",
      exports: { "./helm": exports },
    }),
  );
  return packages;
}

/** The exact publishable artifact of a real compiled UI project (daemon publish path). */
export async function buildUiArtifact(
  sources: readonly UiSource[],
  s4 = false,
  helmRoot = false,
  barrels?: LibraryPartitionBarrels,
  effectsAnalysis?: false,
) {
  const compiled = await compileUiProject(sources, { ...UI_RENDER_PINS }, s4, {
    helmRoot,
    ...(barrels === undefined ? {} : { barrels }),
    ...(effectsAnalysis === undefined ? {} : { effectsAnalysis }),
  });
  const { derived, input, browser } = compiled;
  const published = await buildPartitionedVersionArtifact({
    ...(effectsAnalysis === undefined
      ? {}
      : { admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis } }),
    project: derived,
    tenantId: UI_RENDER_TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: sources[0]!.path,
      imports: derived.files[0]!.imports,
      serverOperations: derived.serverOperations,
      nativeSolidDataOperations: input.nativeSolidDataOperations,
      uiPlan: compiled.artifact,
      assets: [
        browser.cold,
        browser.library,
        ...(browser.ecosystem === undefined ? [] : [browser.ecosystem]),
      ].map((module) => ({
        path: module.url.slice(1),
        contentType: "text/javascript" as const,
        bytesBase64: Buffer.from(module.bytes).toString("base64"),
        contentId: hashCanonicalId("b3:", module.bytes),
      })),
    },
  });
  return { compiled, published };
}

export type UiArtifact = Awaited<ReturnType<typeof buildUiArtifact>>;

/**
 * A per-file artifact cache: equal sources and flags compile once. The returned artifact is shared,
 * so callers must treat it as read-only.
 */
export function uiArtifactCache(): (
  sources: readonly UiSource[],
  s4?: boolean,
  helmRoot?: boolean,
) => Promise<UiArtifact> {
  const built = new Map<string, Promise<UiArtifact>>();
  return (sources, s4 = false, helmRoot = false) => {
    const key = JSON.stringify([sources, s4, helmRoot]);
    let artifact = built.get(key);
    if (artifact === undefined) {
      artifact = buildUiArtifact(sources, s4, helmRoot);
      built.set(key, artifact);
    }
    return artifact;
  };
}

export async function openUiImage(
  sources: readonly UiSource[],
  options: {
    readonly s4?: boolean;
    /** Wrap the entry in the generated Helm root, as the project service does. */
    readonly helmRoot?: boolean;
    /** The project's `node_modules` the executor links project packages from. */
    readonly projectPackages?: string;
    /**
     * A runtime root searched before the environment's, as an installed release's own copies are.
     * The source checkout's `packages/` root holds the unassembled `karst` package.
     */
    readonly releasePackages?: string;
    readonly watchdogGraceMs?: number;
    readonly deadlineMs?: number;
    readonly uiRenderWatchdogMs?: number;
    /** The release's Lucide assets directory. */
    readonly lucideRoot?: string;
    /** The artifact `sources` compile to, already built (see `uiArtifactCache`). */
    readonly artifact?: UiArtifact;
  } = {},
): Promise<OpenedUiImage> {
  const { compiled, published } =
    options.artifact ??
    (await buildUiArtifact(sources, options.s4 === true, options.helmRoot === true));
  const root = await mkdtemp(join(tmpdir(), "karst-ui-render-"));
  const store = new FsArtifactStore(root);
  const imageId = await store.publish(published);
  const restored = await store.getImage(UI_RENDER_TENANT, published.v);
  const selected = await admitSelectedArtifactForServing({
    artifact: restored.artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      artifactPins: UI_RENDER_PINS,
    },
    enableUiPlanBinding: true,
  });
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: UI_RENDER_TENANT,
    deadlineMs: options.deadlineMs ?? 5_000,
    ...(options.uiRenderWatchdogMs === undefined
      ? {}
      : { uiRenderWatchdogMs: options.uiRenderWatchdogMs }),
    ...(options.projectPackages === undefined && options.releasePackages === undefined
      ? {}
      : {
          packageSources: (({ runtime }) => ({
            runtime:
              options.releasePackages === undefined
                ? runtime
                : [options.releasePackages, ...runtime],
            ...(options.projectPackages === undefined ? {} : { project: options.projectPackages }),
          }))(modulePackageSourcesFromEnvironment()),
        }),
    ...(options.watchdogGraceMs === undefined ? {} : { watchdogGraceMs: options.watchdogGraceMs }),
    ...(options.lucideRoot === undefined ? {} : { lucideRoot: options.lucideRoot }),
  });
  try {
    const disposition = await executor.activateVersion(
      imageId,
      restored.artifact.serverModules,
      restored.artifact.routes,
      restored.artifact.serverPackages,
      restored.artifact.v,
      undefined,
      selected,
    );
    return {
      compiled,
      executor,
      imageId,
      selected,
      disposition,
      root,
      async close() {
        await executor.disposeVersion(imageId).catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

/** A document render of `url` from a real image, with no session and no receiver. */
export function uiRenderRequest(
  image: OpenedUiImage,
  url: string,
  overrides: Partial<UiRenderRequestV1> = {},
): UiRenderRequestV1 {
  const uiPlan = image.selected.uiPlan!;
  return {
    attemptId: `pba1_${"a".repeat(32)}` as UiBootstrapAttemptIdV1,
    releaseImageId: image.imageId,
    pinned: { releaseImageId: image.imageId } as PinnedVersion,
    uiPlan,
    url,
    session: undefined,
    me: null,
    scope: null,
    hydration: uiBootstrapHydrationFor(uiPlan),
    signal: new AbortController().signal,
    retainQueryBinding: () => undefined,
    ...UI_RENDER_STREAM_DEFAULTS,
    ...overrides,
  };
}

/** A render result with the streamed document reassembled: shell, then every chunk in order. */
type BufferedUiRenderResult =
  | Exclude<UiRenderResultV1, { readonly kind: "complete" }>
  | (Extract<UiRenderResultV1, { readonly kind: "complete" }> & {
      readonly html: string;
      readonly hydrationScript: string;
      readonly headHtml: string;
      readonly routeId: string | null;
    });

export interface BufferedUiRenderPort {
  /** `writes` receives each emitted piece in order (`shell` first), for ordering assertions. */
  render(request: UiRenderRequestV1, writes?: string[]): Promise<BufferedUiRenderResult>;
}

/** Wraps a render port so a test reads one whole document; the request's own `emit` still sees each piece. */
export function bufferedUiRenderPort(port: UiRenderPortV1): BufferedUiRenderPort {
  return Object.freeze({
    async render(
      request: UiRenderRequestV1,
      writes: string[] = [],
    ): Promise<BufferedUiRenderResult> {
      let facts: UiRenderShellFactsV1 | undefined;
      const result = await port.render({
        ...request,
        emit: {
          shell(html, shellFacts) {
            request.emit.shell(html, shellFacts);
            facts = shellFacts;
            writes.push(html);
          },
          chunk(html) {
            request.emit.chunk(html);
            writes.push(html);
          },
        },
      });
      if (result.kind !== "complete") return result;
      if (facts === undefined) throw new Error("complete render emitted no shell");
      return {
        ...result,
        html: writes.join(""),
        hydrationScript: facts.hydrationScript,
        headHtml: facts.headHtml,
        routeId: facts.routeId,
      };
    },
  });
}

/** A request's streaming members with no receiver: the deadline never fires, emitted pieces are dropped. */
const UI_RENDER_STREAM_DEFAULTS: Pick<UiRenderRequestV1, "deadline" | "emit"> = Object.freeze({
  deadline: new AbortController().signal,
  emit: Object.freeze({ shell: () => undefined, chunk: () => undefined }),
});
