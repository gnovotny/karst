import { join } from "node:path";
import type { Stats } from "node:fs";

import { canonicalJsonText, randomToken, sha256Hex } from "@karst/crypto";
import {
  CONFIGURATION_TEXT_MAX_BYTES,
  type ConfigurationChangeV1,
  type ConfigurationCommandV1,
  type ConfigurationStatusV1,
} from "@karst/helm/configuration-protocol";

import { resolveProjectAgentConfiguration } from "./agent-composition.js";
import type { ProjectConfigurationDrift } from "./configuration-drift.js";
import type { KarstConfigurationRegistries } from "./configuration-resolution.js";
import {
  applyKarstConfigurationChanges,
  KARST_CONFIGURATION_EDITABLE_PATHS,
  karstConfigurationSettings,
} from "./configuration-settings.js";
import {
  parseKarstConfiguration,
  KARST_CONFIGURATION_FILENAME,
  validateKarstConfiguration,
  type KarstAdmissionRuntime,
  type KarstConfiguration,
} from "./definition.js";
import { errnoCode, errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  karstConfigurationAuthNeedsAdmin,
  karstConfigurationChanged,
  karstConfigurationInvalid,
  browserRuntimeConfigurationFixed,
} from "./diagnostics.js";
import { HistoryRequestError } from "./project-history-diagnostics.js";
import type { LocatedProjectRoot, ProjectRootFileSystem } from "./project-root.js";

/**
 * The project root file system plus the write and rename an atomic replacement of
 * `karst.config.json` needs. On the browser runtime the service's `node:fs` is the runtime's.
 */
export interface ProjectConfigurationFileSystem extends ProjectRootFileSystem {
  writeFile(
    path: string,
    data: string,
    options: { readonly flag: "wx"; readonly mode: number },
  ): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

/** The port behind `POST /__karst/configuration/commands`. */
export interface ProjectConfigurationCommandsV1 {
  /** `authLocked`: the caller may not change the file's `auth` block (KST_ROLE_REQUIRED). */
  run(command: ConfigurationCommandV1, authLocked?: boolean): Promise<ConfigurationStatusV1>;
}

/**
 * `text`'s `auth` block, comparable whatever its key order. Null when `text` is no JSON object or the
 * block has no canonical form, so a file that cannot be compared counts as different.
 */
function authBlockOf(text: string): string | null {
  try {
    const raw = JSON.parse(text) as unknown;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const { auth } = raw as { readonly auth?: unknown };
    return auth === undefined ? "absent" : canonicalJsonText(auth);
  } catch {
    return null;
  }
}

interface ConfigurationFile {
  readonly text: string;
  readonly digest: string;
  readonly mode: number;
}

const encoder = new TextEncoder();

/**
 * `status` reads the file, its drift against the running composition and the setting rows. `set`
 * and `replace` refuse a stale basis (KST_CONFIGURATION_CHANGED_ON_DISK) and an invalid result (KST_CONFIGURATION_INVALID, KST_UNKNOWN_AGENT_CONFIGURATION) before
 * writing, then replace the file through a temporary file in the project root and a rename, so a
 * reader never sees a partial file. Writes run one at a time: two saves on the same basis cannot
 * both pass the basis check, so the second refuses instead of overwriting the first. Disabling auth
 * or opening sign-up takes effect at the next start, on a public port, so `auth` is an admin's:
 * no `set` row names it, and a `replace` that changes it refuses while `authLocked`. On the
 * the browser runtime every start writes the file again, so `set` and `replace` refuse (KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY) before
 * reading it.
 */
export function createProjectConfigurationCommands(input: {
  readonly project: Pick<LocatedProjectRoot, "root" | "configurationPath">;
  /** The startup configuration: the `running` value of every row. */
  readonly running: KarstConfiguration;
  readonly runtime: KarstAdmissionRuntime;
  readonly registries: KarstConfigurationRegistries;
  readonly fileSystem: ProjectConfigurationFileSystem;
  /** Drift of the configuration that `fileSystem` serves against the running composition. */
  readonly inspectDrift: (fileSystem: ProjectRootFileSystem) => Promise<ProjectConfigurationDrift>;
}): ProjectConfigurationCommandsV1 {
  const { fileSystem, runtime, registries } = input;
  const path = input.project.configurationPath;
  let writes: Promise<unknown> = Promise.resolve();

  async function read(): Promise<ConfigurationFile> {
    let stats: Stats;
    let text: string;
    try {
      stats = await fileSystem.lstat(path);
    } catch (error) {
      throw karstConfigurationInvalid(path, "unreadable", errorDetail(error), error);
    }
    if (stats.isSymbolicLink()) {
      throw karstConfigurationInvalid(
        path,
        "configuration-symlink",
        "karst.config.json must not be a symbolic link",
      );
    }
    if (!stats.isFile()) {
      throw karstConfigurationInvalid(
        path,
        "configuration-not-file",
        "karst.config.json must be a regular file",
      );
    }
    try {
      text = await fileSystem.readFile(path, "utf8");
    } catch (error) {
      throw karstConfigurationInvalid(path, "unreadable", errorDetail(error), error);
    }
    const bytes = encoder.encode(text);
    if (bytes.byteLength > CONFIGURATION_TEXT_MAX_BYTES) {
      throw karstConfigurationInvalid(
        path,
        "unreadable",
        `karst.config.json exceeds ${String(CONFIGURATION_TEXT_MAX_BYTES)} bytes`,
      );
    }
    return Object.freeze({ text, digest: sha256Hex(bytes), mode: stats.mode & 0o777 });
  }

  async function status(): Promise<ConfigurationStatusV1> {
    const file = await read();
    let raw: unknown;
    try {
      raw = JSON.parse(file.text) as unknown;
    } catch {
      raw = undefined;
    }
    // Drift of the bytes just read, so `text`, `digest` and `drift` describe one file.
    const drift = await input.inspectDrift(
      Object.freeze({
        realpath: (target: string) => fileSystem.realpath(target),
        lstat: (target: string) => fileSystem.lstat(target),
        readFile: async (target: string, encoding: "utf8") =>
          target === path ? file.text : fileSystem.readFile(target, encoding),
      }),
    );
    return Object.freeze({
      revision: 1,
      outcome: "status",
      digest: file.digest,
      text: file.text,
      drift:
        "diagnostic" in drift
          ? Object.freeze({ state: "invalid" as const, diagnostic: drift.diagnostic })
          : Object.freeze({ state: drift.status.state }),
      settings: karstConfigurationSettings({
        raw,
        running: input.running,
        runtime,
        instructionSets: registries.instructionSets,
      }),
    });
  }

  /** Steps 1 and 3: the current file at `basis`, and `next` valid for the running profile. */
  async function current(basis: string): Promise<ConfigurationFile> {
    const file = await read();
    if (file.digest !== basis) throw karstConfigurationChanged(path);
    return file;
  }

  function admit(configuration: KarstConfiguration): void {
    resolveProjectAgentConfiguration(configuration, path, registries, runtime);
  }

  async function write(file: ConfigurationFile, text: string): Promise<void> {
    const temporary = join(
      input.project.root,
      `.${KARST_CONFIGURATION_FILENAME}.${randomToken(8, "hex")}.tmp`,
    );
    try {
      await fileSystem.writeFile(temporary, text, { flag: "wx", mode: file.mode });
      await fileSystem.rename(temporary, path);
    } catch (error) {
      // A write can fail after creating the temporary file; only an exclusive-create clash is not ours.
      if (errnoCode(error) !== "EEXIST") await fileSystem.unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async function set(basis: string, changes: readonly ConfigurationChangeV1[]): Promise<void> {
    for (const change of changes) {
      if (!KARST_CONFIGURATION_EDITABLE_PATHS.has(change.path)) {
        throw new HistoryRequestError(
          "request-shape",
          `${change.path} is not a setting a control changes; edit the file instead.`,
          "path",
        );
      }
    }
    const file = await current(basis);
    let raw: unknown;
    try {
      raw = JSON.parse(file.text) as unknown;
    } catch (error) {
      throw karstConfigurationInvalid(path, "malformed-json", "expected valid JSON", error);
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw karstConfigurationInvalid(path, "not-object", "expected an object");
    }
    const next = applyKarstConfigurationChanges(raw as Record<string, unknown>, changes, path);
    admit(validateKarstConfiguration(next, path));
    await write(file, `${JSON.stringify(next, null, 2)}\n`);
  }

  async function replace(basis: string, text: string, authLocked: boolean): Promise<void> {
    const file = await current(basis);
    const next = parseKarstConfiguration(text, path);
    if (authLocked) {
      const before = authBlockOf(file.text);
      if (before === null || before !== authBlockOf(text)) {
        throw karstConfigurationAuthNeedsAdmin(path);
      }
    }
    admit(next);
    await write(file, text);
  }

  function exclusive(operation: () => Promise<void>): Promise<ConfigurationStatusV1> {
    const done = writes.then(operation);
    writes = done.catch(() => undefined);
    return done.then(status);
  }

  return Object.freeze({
    run(command: ConfigurationCommandV1, authLocked = false): Promise<ConfigurationStatusV1> {
      if (command.kind !== "status" && runtime === "browser-runtime") {
        return Promise.reject(browserRuntimeConfigurationFixed(path));
      }
      switch (command.kind) {
        case "status":
          return status();
        case "set":
          return exclusive(() => set(command.basis, command.changes));
        case "replace":
          return exclusive(() => replace(command.basis, command.text, authLocked));
      }
    },
  });
}
