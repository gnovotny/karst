import { lstatSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CompleteCanonicalProjectSourceV1 } from "@karst/atlas";
import {
  isStarterAssetPath,
  isStarterSourcePath,
  parseStarterManifest,
  PROJECT_OPENING_SCHEMA,
  STARTER_NAME,
  starterContentHash,
  starterHistoryIdentity,
  withStarterConfiguration,
  type StarterAsset,
  type StarterContent,
  type StarterContentHash,
  type StarterFile,
} from "@karst/catalog/starters";
import type { AcceptedHistoryConnection, SqliteRow } from "@karst/os";
import { BrowserRuntimeProfileError, type BrowserRuntimeProfile } from "@karst/os/browser-profile";

import {
  isSelectedSavedProjectAssetPathV2,
  type CompleteCanonicalProjectAssetsV1,
} from "@karst/authoring/project-session";
import {
  entryModuleForConfiguration,
  nativeFilesystemForConfiguration,
  parseKarstConfiguration,
  KARST_CONFIGURATION_FILENAME,
} from "./definition.js";
import { canonicalJson } from "./atomic-store.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  historySourcedProjectFolderPresent,
  projectOpeningRefused,
  projectHistoryLocationNotEmpty,
  projectSourceModeMismatch,
} from "./diagnostics.js";
import { projectSourceFileKind } from "./bootstrap.js";
import { OPENING_FILE } from "./project-starter.js";
import type { ValidatedProjectRoot } from "./project-root.js";

/**
 * The accepted history records the source mode when it
 * is created, so every open checks the configuration against that record.
 */
export function requireRecordedSourceMode(
  project: ValidatedProjectRoot,
  history: { readonly nativeFilesystem: boolean },
): void {
  if (nativeFilesystemForConfiguration(project.configuration) !== history.nativeFilesystem) {
    throw projectSourceModeMismatch(project.configurationPath, history.nativeFilesystem);
  }
}

/**
 * The ordered source-mode check for opening and
 * upgrade. `recorded` is the accepted history's recorded mode, or undefined
 * when no history exists yet. The recorded mode is checked first (KST_SOURCE_MODE_MISMATCH),
 * then a history-sourced root must hold neither `src/` nor `public/`
 * (KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT, or KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT once a history is recorded), which it never reads. The
 * order and the KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT repair keep the two refusals from sending the user back
 * and forth: with a recorded history mode, the folder is removed rather than the
 * setting flipped.
 */
export function requireProjectSourceMode(
  project: ValidatedProjectRoot,
  recorded: boolean | undefined,
): void {
  if (recorded !== undefined) requireRecordedSourceMode(project, { nativeFilesystem: recorded });
  requireNoSourceFolders(project, recorded, false);
}

/**
 * The KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT/KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT half of `requireProjectSourceMode`. Opening runs it after
 * recovery so the message can say whether the recorded history is empty
 * (`historyEmpty`); callers that never recover pass false.
 */
export function requireNoSourceFolders(
  project: ValidatedProjectRoot,
  recorded: boolean | undefined,
  historyEmpty: boolean,
): void {
  if (nativeFilesystemForConfiguration(project.configuration)) return;
  for (const folder of ["src", "public"] as const) {
    const folderPath = join(project.root, folder);
    if (pathPresent(folderPath)) {
      throw historySourcedProjectFolderPresent({
        configurationPath: project.configurationPath,
        folder,
        folderPath,
        historyRecorded: recorded !== undefined,
        historyEmpty,
      });
    }
  }
}

function pathPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The starter a history-sourced project opens with, as `karst create`
 * wrote it. It carries the starter's files, so the opening reads no starter from the release.
 */
export interface ProjectOpening extends StarterContent {
  readonly starter: string;
  readonly contentHash: StarterContentHash;
}

function projectOpeningPath(project: ValidatedProjectRoot): string {
  return join(project.karstDirectory, OPENING_FILE);
}

/**
 * Reads the opening a history-sourced project opens with
 * while its accepted history is empty. The file is required: empty history
 * without it can mean `.karst/` was lost, and a fresh starter would hide that.
 */
export async function readProjectOpening(project: ValidatedProjectRoot): Promise<ProjectOpening> {
  const path = projectOpeningPath(project);
  const expected = `the ${PROJECT_OPENING_SCHEMA} opening that karst create --no-native-filesystem writes`;
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw projectOpeningRefused(
        path,
        "opening-missing",
        `accepted history is empty and ${path} does not exist; restore .karst/ if its history ` +
          `was lost, or write ${expected} to ${path} to open a new starter`,
      );
    }
    throw projectOpeningRefused(
      path,
      "opening-invalid",
      `${path} is unreadable (${errorDetail(error)}); it must contain exactly ${expected}`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const opening = projectOpeningOf(value, entryModuleForConfiguration(project.configuration));
  if (typeof opening === "string") {
    throw projectOpeningRefused(
      path,
      "opening-invalid",
      `${path} must contain exactly ${expected}; ${opening}`,
    );
  }
  return opening;
}

const exactKeys = (value: object, keys: string): boolean =>
  Object.keys(value).sort().join(",") === keys;
const LONE_SURROGATE = /\p{Cs}/u;

/** Strict base64: the bytes when `text` is their exact encoding. */
function base64Bytes(text: unknown): Uint8Array | undefined {
  if (typeof text !== "string") return undefined;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? new Uint8Array(bytes) : undefined;
}

/**
 * The opening, when `value` is one exactly: its files and assets each in strict bytewise path
 * order, hashed as stated. Otherwise the first check it fails. Strings must be well-formed so that
 * the hashed text and the encoded bytes agree.
 */
function projectOpeningOf(value: unknown, entry: string): ProjectOpening | string {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "it is not a JSON object";
  if (
    !exactKeys(value, "assets,configuration,contentHash,dependencies,files,routing,schema,starter")
  )
    return "its keys are not schema, starter, contentHash, routing, dependencies, configuration, files and assets";
  const { schema, starter, contentHash, routing, dependencies, configuration, files, assets } =
    value as Record<string, unknown>;
  if (schema !== PROJECT_OPENING_SCHEMA) return `its schema is not ${PROJECT_OPENING_SCHEMA}`;
  if (typeof starter !== "string" || !STARTER_NAME.test(starter))
    return "its starter is not a starter name";
  if (typeof contentHash !== "string") return "its contentHash is not a string";
  if (
    routing !== null &&
    (typeof routing !== "object" ||
      Array.isArray(routing) ||
      !exactKeys(routing, "directory,pages") ||
      (routing as Record<string, unknown>).directory !== "src/routes" ||
      (routing as Record<string, unknown>).pages !== "files")
  ) {
    return 'its routing is neither null nor { "directory": "src/routes", "pages": "files" }';
  }
  if (!Array.isArray(files)) return "its files are not an array";
  const owned: StarterFile[] = [];
  for (const file of files as unknown[]) {
    if (
      typeof file !== "object" ||
      file === null ||
      Array.isArray(file) ||
      !exactKeys(file, "content,path")
    ) {
      return `file ${owned.length} is not exactly { path, content }`;
    }
    const { path, content } = file as Record<string, unknown>;
    if (typeof path !== "string" || LONE_SURROGATE.test(path) || !isStarterSourcePath(path)) {
      return `file ${owned.length} has no starter source path under src/ (.ts, .tsx, .css)`;
    }
    if (typeof content !== "string" || LONE_SURROGATE.test(content))
      return `${path} has no well-formed text content`;
    const previous = owned.at(-1);
    if (
      previous !== undefined &&
      Buffer.compare(Buffer.from(previous.path), Buffer.from(path)) >= 0
    ) {
      return `${path} is not after ${previous.path} in bytewise path order`;
    }
    owned.push(Object.freeze({ path, content }));
  }
  if (!owned.some((file) => file.path === entry))
    return `its files have no ${entry}, the configured entry module`;
  let manifest: Pick<StarterContent, "dependencies" | "configuration">;
  try {
    manifest = parseStarterManifest({ dependencies, configuration });
  } catch (error) {
    return `its manifest ${(error as Error).message}`;
  }
  if (!Array.isArray(assets)) return "its assets are not an array";
  const ownedAssets: StarterAsset[] = [];
  for (const asset of assets as unknown[]) {
    if (
      typeof asset !== "object" ||
      asset === null ||
      Array.isArray(asset) ||
      !exactKeys(asset, "bytes,path")
    ) {
      return `asset ${ownedAssets.length} is not exactly { path, bytes }`;
    }
    const { path, bytes } = asset as Record<string, unknown>;
    if (typeof path !== "string" || LONE_SURROGATE.test(path) || !isStarterAssetPath(path))
      return `asset ${ownedAssets.length} has no path under public/`;
    // An asset a folder capture would not take is refused, never dropped.
    if (!isSelectedSavedProjectAssetPathV2(path)) return `${path} is not a project asset`;
    const decoded = base64Bytes(bytes);
    if (decoded === undefined) return `${path} has no base64 bytes`;
    const previous = ownedAssets.at(-1);
    if (
      previous !== undefined &&
      Buffer.compare(Buffer.from(previous.path), Buffer.from(path)) >= 0
    ) {
      return `${path} is not after ${previous.path} in bytewise path order`;
    }
    ownedAssets.push(Object.freeze({ path, bytes: decoded }));
  }
  const content: StarterContent = Object.freeze({
    routing:
      routing === null ? null : Object.freeze({ directory: "src/routes", pages: "files" } as const),
    dependencies: manifest.dependencies,
    configuration: manifest.configuration,
    files: Object.freeze(owned),
    assets: Object.freeze(ownedAssets),
  });
  if (starterContentHash(content) !== contentHash)
    return "its routing, manifest, files and assets differ from its contentHash";
  return Object.freeze({ starter, contentHash: contentHash as StarterContentHash, ...content });
}

/** The seed the service process imports into an empty history, and the lineage that history must then carry. */
export interface OpeningHistory {
  readonly bytes: Uint8Array;
  readonly lineage: { readonly sessionId: string; readonly walEpoch: string };
}

/**
 * The opening's admitted history, which karstbox writes beside the
 * opening from the selected starter's bundle. The bundle was compiled under the image's starter
 * configuration with the opening's routing and configuration (`withStarterConfiguration`), so a
 * project configured otherwise opens from the opening's files instead. With that configuration, a missing or unreadable seed refuses: the
 * karstbox never compiles a starter itself. Read only inside the locked importer's empty-pool
 * callback; existing history never selects a seed.
 */
export async function readOpeningHistory(
  project: ValidatedProjectRoot,
  profile: BrowserRuntimeProfile,
  historyRoot: string,
): Promise<OpeningHistory | undefined> {
  if (nativeFilesystemForConfiguration(project.configuration)) return undefined;
  requireNoSourceFolders(project, undefined, false);
  const imageRoot = dirname(profile.bootConfigPath);
  const configurationPath = join(imageRoot, "starter", KARST_CONFIGURATION_FILENAME);
  let configurationText: string;
  try {
    configurationText = await readFile(configurationPath, "utf8");
  } catch {
    throw new BrowserRuntimeProfileError("opening-history-unreadable");
  }
  // Parsed alone first: a malformed image configuration refuses (KST_CONFIGURATION_INVALID) before the opening is
  // read, and `withStarterConfiguration` reads only JSON.
  parseKarstConfiguration(configurationText, configurationPath);
  const opening = await readProjectOpening(project);
  const configuration = parseKarstConfiguration(
    withStarterConfiguration(configurationText, opening),
    configurationPath,
  );
  if (canonicalJson(configuration) !== canonicalJson(project.configuration)) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(openingHistoryPath(project)));
  } catch (error) {
    throw new BrowserRuntimeProfileError(
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "opening-history-missing"
        : "opening-history-unreadable",
    );
  }
  // An empty OPFS pool does not authorize replacing unexpected filesystem history state.
  let entries: string[];
  try {
    entries = await readdir(historyRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    entries = [];
  }
  if (entries.length !== 0) {
    throw projectHistoryLocationNotEmpty(historyRoot, {
      reason: "opening-location-not-empty",
      entries,
    });
  }
  return Object.freeze({
    bytes,
    lineage: starterHistoryIdentity(profile.imageVersion, opening.contentHash),
  });
}

/**
 * An imported seed must be the opening's own history, compiled for this
 * image: its store identity (`store_meta`, written by `createStarterHistory`) is the lineage.
 * Another lineage means the seed and the opening came from different bundles or images.
 */
export function requireOpeningHistoryLineage(
  connection: AcceptedHistoryConnection,
  lineage: OpeningHistory["lineage"],
): void {
  let row: SqliteRow | undefined;
  try {
    row = connection
      .prepare("SELECT session_id, wal_epoch FROM store_meta WHERE singleton = 1")
      .get();
  } catch {
    row = undefined;
  }
  if (row?.session_id !== lineage.sessionId || row.wal_epoch !== lineage.walEpoch) {
    throw new BrowserRuntimeProfileError("opening-history-mismatched");
  }
}

/** Where karstbox writes the opening's admitted history. */
function openingHistoryPath(project: ValidatedProjectRoot): string {
  return join(project.karstDirectory, "opening-history.sqlite");
}

/** Removes the opening file once the opening it selected is durable. */
export async function removeProjectOpening(project: ValidatedProjectRoot): Promise<void> {
  await rm(projectOpeningPath(project), { force: true });
}

/**
 * The opening request a folder capture of the starter would produce, built from the opening's
 * files and assets (each one the saved-workspace asset roster selects), already in bytewise path
 * order. The file kinds follow `captureProjectWorkspace`.
 */
export function projectOpeningContent(opening: ProjectOpening): {
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
} {
  const encoder = new TextEncoder();
  return Object.freeze({
    source: Object.freeze({
      revision: 1 as const,
      files: Object.freeze(
        opening.files.map((file) =>
          Object.freeze({
            path: file.path,
            kind: projectSourceFileKind(file.path),
            bytes: encoder.encode(file.content),
          }),
        ),
      ),
    }),
    assets: Object.freeze({
      revision: 1 as const,
      assets: opening.assets,
    }),
  });
}
