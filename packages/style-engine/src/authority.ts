import { blake3_256 } from "@karst/crypto";

import type { StyleDiagnostic, StyleResult } from "./model";

import {
  PINNED_TAILWIND_ASSETS,
  TAILWIND_ASSET_PATHS,
  TAILWIND_PACKAGE,
  type GeneratedPinnedTailwindAsset,
  type PinnedTailwindAssetPath,
} from "./tailwind-assets.gen";

/**
 * The schema version of the style-engine facts a format-4 checkpoint persists —
 * the value that lands in `CheckpointStyleAuthorityV4.engineSchemaVersion`.
 *
 * It names the SHAPE and MEANING of that persisted record, not the engine's
 * behaviour: two engines that emit different CSS but record the same six fields
 * with the same meanings share this version. It is deliberately separate from
 * the Tailwind pin and from the authority id, both of which it rides alongside.
 *
 * **Bump it when, and only when, a stored checkpoint's style authority record
 * would mean something different to a reader that did not know about the
 * change.** Concretely: a field added, removed, or renamed in
 * `CheckpointStyleAuthorityV4`; a field's value re-derived from a different
 * source; or a field's admissible range widened or narrowed. Do NOT bump it for
 * a Tailwind version/integrity change, a catalog change, or a safety-limit
 * change — each of those already rides its own field, and bumping here as well
 * would make the version track values rather than schema.
 *
 * A silent change is the failure this constant exists to prevent: the value
 * rides every format-4 checkpoint, so changing it without changing what the
 * record means re-labels history, and changing the record's meaning without
 * bumping it leaves stored checkpoints claiming a schema they do not satisfy.
 */
export const STYLE_ENGINE_SCHEMA_VERSION = "style-engine-v1";

export type TailwindVirtualPath =
  | "tailwindcss"
  | "tailwindcss/theme.css"
  | "tailwindcss/preflight.css"
  | "tailwindcss/utilities.css";

export const TAILWIND_VIRTUAL_PATHS: readonly TailwindVirtualPath[] = Object.freeze([
  ...TAILWIND_ASSET_PATHS,
]);

type PinnedTailwindAssets = Readonly<Record<PinnedTailwindAssetPath, GeneratedPinnedTailwindAsset>>;

export interface ResolvedTailwindStylesheet {
  readonly path: TailwindVirtualPath;
  readonly content: string;
  readonly base: "host://style/";
  readonly byteLength: number;
  readonly blake3: string;
}

function importResolutionDiagnostic(specifier: string): StyleDiagnostic {
  return {
    code: "KST_STYLE_IMPORT_INVALID",
    fault: "system",
    category: "import-resolution",
    message: `stylesheet import is outside the pinned virtual authority: ${JSON.stringify(specifier)}`,
    primarySite: { path: "style.css" },
    relatedSites: [],
    repair: {
      id: "use-required-style-import",
      params: { specifier, expectedOrder: [...TAILWIND_VIRTUAL_PATHS] },
    },
  };
}

const decoder = new TextDecoder();
const VIRTUAL_BASE = "host://style/" as const;

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/**
 * The generated pinned assets are compiled into the executable, so a process does not re-hash its
 * own constants at load; the style-engine authority test checks the generated hashes.
 */
export function verifyPinnedTailwindAssets(assets: PinnedTailwindAssets): void {
  for (const path of TAILWIND_ASSET_PATHS) {
    const asset = assets[path];
    if (asset === undefined || asset.path !== path) {
      throw new Error(`pinned Tailwind asset integrity failure for ${path}: missing or mis-keyed`);
    }
    if (asset.bytes.byteLength !== asset.byteLength) {
      throw new Error(`pinned Tailwind asset integrity failure for ${path}: byte length changed`);
    }
    if (hex(blake3_256(asset.bytes)) !== asset.blake3) {
      throw new Error(`pinned Tailwind asset integrity failure for ${path}: BLAKE3 changed`);
    }
  }
}

export function resolveTailwindStylesheet(
  specifier: string,
): StyleResult<ResolvedTailwindStylesheet> {
  if (!(TAILWIND_ASSET_PATHS as readonly string[]).includes(specifier)) {
    return { ok: false, diagnostics: [importResolutionDiagnostic(specifier)] };
  }
  const path = specifier as PinnedTailwindAssetPath;
  const asset = PINNED_TAILWIND_ASSETS[path];
  return {
    ok: true,
    value: Object.freeze({
      path,
      content: decoder.decode(asset.bytes),
      base: VIRTUAL_BASE,
      byteLength: asset.byteLength,
      blake3: asset.blake3,
    }),
    warnings: [],
  };
}

export function pinnedTailwindMetadata(): StyleEngineTailwindMetadata {
  return Object.freeze({
    version: TAILWIND_PACKAGE.version,
    packageIntegrity: TAILWIND_PACKAGE.integrity,
  });
}

export interface PinnedTailwindInstalledInput {
  readonly path: "theme.css" | "preflight.css" | "utilities.css";
  readonly bytes: Uint8Array;
}

/** Exact package/file material the installed authority must bind before this engine is composed. */
export function pinnedTailwindInstalledInputs(): Readonly<{
  readonly name: "tailwindcss";
  readonly version: "4.3.2";
  readonly integrity: string;
  readonly files: readonly PinnedTailwindInstalledInput[];
}> {
  return Object.freeze({
    name: "tailwindcss",
    version: TAILWIND_PACKAGE.version,
    integrity: TAILWIND_PACKAGE.integrity,
    files: Object.freeze([
      Object.freeze({
        path: "theme.css" as const,
        bytes: PINNED_TAILWIND_ASSETS["tailwindcss/theme.css"].bytes,
      }),
      Object.freeze({
        path: "preflight.css" as const,
        bytes: PINNED_TAILWIND_ASSETS["tailwindcss/preflight.css"].bytes,
      }),
      Object.freeze({
        path: "utilities.css" as const,
        bytes: PINNED_TAILWIND_ASSETS["tailwindcss/utilities.css"].bytes,
      }),
    ]),
  });
}

interface StyleEngineTailwindMetadata {
  readonly version: "4.3.2";
  readonly packageIntegrity: string;
}

/**
 * The PRODUCER-side pin refusal, and the one place the engine states it.
 *
 * It carries `KST_STYLE_COMPILER_PIN_MISMATCH` — the registered *"pinned compiler/authority invariant"*
 * system fault (`docs/specs/diagnostics.md`) — because an authority naming a
 * Tailwind build the engine is not pinned to is precisely that invariant, and a
 * bare `throw` here would be an uncoded escape at the boundary the pin exists to
 * hold. There is deliberately NO `repair`: KST_STYLE_COMPILER_PIN_MISMATCH is registered with no authored
 * repair, and no edit the authoring model can make to a project repairs an engine
 * whose own pin disagrees with the authority it was handed. The shape otherwise
 * matches the sibling DECODERS (project service `format4CheckpointError`,
 * `sessionStyleHeadOfCheckpoint`): coded message, `code`, `fault`.
 */
export function assertPinnedTailwindMetadata(metadata: StyleEngineTailwindMetadata): void {
  if (
    metadata.version !== TAILWIND_PACKAGE.version ||
    metadata.packageIntegrity !== TAILWIND_PACKAGE.integrity
  ) {
    throw Object.assign(
      new Error(
        `KST_STYLE_COMPILER_PIN_MISMATCH: style engine authority names Tailwind ${JSON.stringify(metadata.version)} ` +
          `with integrity ${JSON.stringify(metadata.packageIntegrity)}, but the engine is pinned ` +
          `to ${JSON.stringify(TAILWIND_PACKAGE.version)} with integrity ` +
          `${JSON.stringify(TAILWIND_PACKAGE.integrity)}`,
      ),
      { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" as const },
    );
  }
}
