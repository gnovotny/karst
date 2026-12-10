/**
 * The style engine's installed inputs: the native packages it names come from the lockfile rows
 * `installedStyleNatives` keeps, and the package stylesheets a project imports are read from the
 * installed `karst` package. Nothing is hashed against a verification table.
 */
import { CATALOG_THEMES } from "@karst/catalog/themes";
import { hashCanonicalId } from "@karst/crypto";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import {
  hostNativeBindingName,
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  pinnedTailwindInstalledInputs,
  type NativeBindingAuthority,
  type StyleCompileNativeAuthority,
} from "@karst/style-engine/project-authority";
import {
  mintPinnedColdStyleAdmittedManifest,
  type ColdStyleAdmittedManifestV1,
} from "@karst/style-engine/internal/cold-style-authority";

import {
  missingInstalledInput,
  readInstalledFile,
  requireInstalledPackageDirectory,
} from "./installed-input.js";
import type { Lockfile } from "@karst/dependencies/lockfile";

import type { ProjectDependencies } from "./project-dependencies.js";

const NATIVE_PACKAGES = Object.freeze({ oxide: OXIDE_PACKAGE, lightningcss: LIGHTNINGCSS_PACKAGE });

type PackageIdentity = Readonly<{ name: string; version: string; integrity: string }>;

/**
 * The lockfile rows the style natives of one role come from: the pinned wrapper instance, and
 * the instances its dependency edges name (one is the host's native binding). An instance the
 * lockfile lacks, or records without integrity, is absent.
 */
interface StyleNativeRowsV1 {
  readonly wrapper: PackageIdentity | null;
  readonly dependencies: Readonly<Record<string, PackageIdentity>>;
}

/** The rows of both roles: the part of the lockfile `installedStyleCompileAuthority` reads. */
export interface InstalledStyleNativesV1 {
  readonly oxide: StyleNativeRowsV1;
  readonly lightningcss: StyleNativeRowsV1;
}

function lockedIdentity(lockfile: Lockfile, key: string | undefined): PackageIdentity | null {
  const instance = key === undefined ? undefined : lockfile.instances.get(key);
  if (instance === undefined || instance.integrity === null) return null;
  return Object.freeze({
    name: instance.name,
    version: instance.version,
    integrity: instance.integrity,
  });
}

function nativeRows(lockfile: Lockfile, role: "oxide" | "lightningcss"): StyleNativeRowsV1 {
  const pinned = NATIVE_PACKAGES[role];
  const wrapper = [...lockfile.instances.values()].find(
    (instance) => instance.name === pinned.name && instance.version === pinned.version,
  );
  const dependencies: Record<string, PackageIdentity> = {};
  for (const [name, key] of Object.entries(wrapper?.dependencies ?? {})) {
    const row = lockedIdentity(lockfile, key);
    if (row !== null) dependencies[name] = row;
  }
  return Object.freeze({
    wrapper: lockedIdentity(lockfile, wrapper?.key),
    dependencies: Object.freeze(dependencies),
  });
}

/** The style native rows of a lockfile (`ProjectDependencies.styleNatives`). */
export function installedStyleNatives(lockfile: Lockfile): InstalledStyleNativesV1 {
  return Object.freeze({
    oxide: nativeRows(lockfile, "oxide"),
    lightningcss: nativeRows(lockfile, "lightningcss"),
  });
}

function binding(
  natives: InstalledStyleNativesV1,
  role: "oxide" | "lightningcss",
  browserProfile: BrowserRuntimeProfile | undefined,
): NativeBindingAuthority {
  const pinned = NATIVE_PACKAGES[role];
  const rows = natives[role];
  if (rows.wrapper === null)
    throw missingInstalledInput("package-missing", `${pinned.name}@${pinned.version}`);
  // The browser image mounts a substitute from its own authenticated image, outside the
  // project's dependency graph; its identity is the image profile's.
  const pin = browserProfile?.substitutePins[role];
  const native =
    pin !== undefined
      ? Object.freeze({ name: pin.name, version: pin.version, integrity: pin.integrity })
      : (() => {
          const name = hostNativeBindingName(role);
          const row = Object.hasOwn(rows.dependencies, name) ? rows.dependencies[name] : undefined;
          if (row === undefined) throw missingInstalledInput("native-package-missing", name);
          return row;
        })();
  return Object.freeze({
    role,
    wrapper: rows.wrapper,
    binding: native,
    policyVersion: NATIVE_SELECTION_POLICY_VERSION,
  });
}

/** The style natives the dependency state installs, named by the lockfile. KST_INSTALLED_PACKAGE_MISSING when absent. */
export function installedStyleCompileAuthority(
  dependencies: Pick<ProjectDependencies, "styleNatives">,
  browserProfile?: BrowserRuntimeProfile,
): StyleCompileNativeAuthority {
  const natives = dependencies.styleNatives;
  if (natives === null) throw missingInstalledInput("package-missing", OXIDE_PACKAGE.name);
  return Object.freeze({
    oxide: binding(natives, "oxide", browserProfile),
    lightningcss: binding(natives, "lightningcss", browserProfile),
    policyVersion: NATIVE_SELECTION_POLICY_VERSION,
  });
}

const CATALOG_THEME = Object.freeze({
  specifier: "karst/catalog/theme.css",
  path: "dist/catalog/theme.css",
});
/** `karst/catalog/themes/<id>.css`, one per catalog theme. */
const CATALOG_THEME_FILES = Object.freeze(
  CATALOG_THEMES.map(({ id }) =>
    Object.freeze({
      specifier: `karst/catalog/themes/${id}.css`,
      path: `dist/catalog/themes/${id}.css`,
    }),
  ),
);
const TW_ANIMATE = Object.freeze({ specifier: "tw-animate-css", path: "dist/tw-animate.css" });

function stylesheet(logicalPath: string, bytes: Uint8Array) {
  return Object.freeze({
    logicalPath,
    bytes,
    byteLength: bytes.byteLength,
    contentId: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    resolutionKind: "package" as const,
    trustClass: "pinned-package" as const,
  });
}

/**
 * The package stylesheets a project imports: the pinned Tailwind sheets the engine compiles,
 * the catalog theme and the catalog themes of the `karst` the dependency root installs, and the
 * `tw-animate-css` the catalog theme imports, found from that `karst`. KST_INSTALLED_PACKAGE_MISSING when a sheet is
 * absent. A library swap reads the catalog theme and themes from its `overlayRoot` instead of
 * the package.
 */
export function installedColdStyleAdmittedAuthority(
  dependencies: Pick<ProjectDependencies, "root">,
  overlayRoot?: string,
): Readonly<{ manifest: ColdStyleAdmittedManifestV1; themeContentId: `b3:${string}` }> {
  const tailwind = pinnedTailwindInstalledInputs();
  const karstRoot = requireInstalledPackageDirectory("karst", dependencies.root);
  const twAnimateRoot = requireInstalledPackageDirectory(TW_ANIMATE.specifier, karstRoot);
  const theme = stylesheet(
    `karst/${CATALOG_THEME.path}`,
    readInstalledFile(overlayRoot ?? karstRoot, CATALOG_THEME.path, CATALOG_THEME.specifier),
  );
  const themes = CATALOG_THEME_FILES.map((file) =>
    stylesheet(
      `karst/${file.path}`,
      readInstalledFile(overlayRoot ?? karstRoot, file.path, file.specifier),
    ),
  );
  const minted = mintPinnedColdStyleAdmittedManifest({
    stylesheets: [
      ...tailwind.files.map((file) => stylesheet(`${tailwind.name}/${file.path}`, file.bytes)),
      theme,
      ...themes,
      stylesheet(
        `${TW_ANIMATE.specifier}/${TW_ANIMATE.path}`,
        readInstalledFile(
          twAnimateRoot,
          TW_ANIMATE.path,
          `${TW_ANIMATE.specifier}/${TW_ANIMATE.path}`,
        ),
      ),
    ],
    edges: [],
    assets: [],
    scannerDocuments: [],
    packageCssExports: [
      { specifier: CATALOG_THEME.specifier, logicalPath: `karst/${CATALOG_THEME.path}` },
      ...CATALOG_THEME_FILES.map((file) => ({
        specifier: file.specifier,
        logicalPath: `karst/${file.path}`,
      })),
      {
        specifier: TW_ANIMATE.specifier,
        logicalPath: `${TW_ANIMATE.specifier}/${TW_ANIMATE.path}`,
      },
    ],
  });
  if (minted.kind !== "admitted") {
    throw Object.assign(new Error(minted.diagnostics[0].message), minted.diagnostics[0]);
  }
  return Object.freeze({ manifest: minted.manifest, themeContentId: theme.contentId });
}
