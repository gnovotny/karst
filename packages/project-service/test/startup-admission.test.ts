import { describe, expect, it, vi } from "vitest";
import type {
  NativeAcceptedProjectHistory,
  ProjectAuthoring,
} from "@karst/authoring/project-session";
import type { ProjectAuthoringHostV2 } from "../src/project-authoring-host.js";
import {
  admissionConfigurationForConfiguration,
  validateKarstConfiguration,
} from "../src/definition.js";
import type { CapturedProjectWorkspace } from "../src/bootstrap.js";
import { releaseUpgradeOriginV1 } from "../src/project-upgrade.js";
import { projectHistoryStartupUpgradeHeld, projectStartupUpgradeHeld } from "../src/diagnostics.js";
import {
  admitDependencyRevisionV1,
  admitProjectStartupConfigurationV1,
  createRepairSectionV1,
  heldStartDependencyExclusiveV1,
  heldStartSettledV1,
  isRepairableStartupRefusal,
  sectionedHeldRepairAuthoringV1,
  repairHeldFolderStartV1,
  StartupCaptureStaleError,
  StartupConfirmationRequiredError,
  type HeldStartConfirmationPendingV1,
  type StartupConfirmationWaitV1,
} from "../src/startup-admission.js";

/** A fake candidate's prepared successor request; `paths` are the source paths it changes. */
const preparedSuccessor = (paths: readonly string[] = []) => ({
  occurrenceRequest: {
    kind: "successor",
    sourceDelta: { mutations: paths.map((path) => ({ path })) },
    assetDelta: { mutations: [] },
  },
});

describe("startup admission configuration", () => {
  it("keeps the accepted row when only partial-component preview policy changes", async () => {
    const base = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
    };
    const enabled = validateKarstConfiguration(base);
    const disabled = validateKarstConfiguration({
      ...base,
      execution: { partialComponentPreviews: false },
    });
    const admission = admissionConfigurationForConfiguration(enabled, "native");
    expect(admissionConfigurationForConfiguration(disabled, "native")).toEqual(admission);

    const accepted = { admissionConfiguration: admission } as NonNullable<
      ReturnType<NativeAcceptedProjectHistory["accepted"]>
    >;
    const history = { accepted: () => accepted } as unknown as NativeAcceptedProjectHistory;
    const host = new Proxy(
      {},
      {
        get() {
          throw new Error("preview policy opened authoring");
        },
      },
    ) as ProjectAuthoringHostV2;
    const result = await admitProjectStartupConfigurationV1({
      history,
      host,
      configuration: admissionConfigurationForConfiguration(disabled, "native"),
      context: async () => {
        throw new Error("preview policy derived a successor");
      },
      signal: new AbortController().signal,
    });
    expect(result).toBe(accepted);
  });
});

describe("startup upgrade", () => {
  it("records the accepted dependency files, not files edited on disk while the service was stopped", async () => {
    const file = (text: string) => ({
      path: "package.json",
      kind: "dependency" as const,
      bytes: new TextEncoder().encode(text),
    });
    const acceptedFiles = [file('{"dependencies":{}}')];
    const sourceFile = {
      path: "src/App.tsx",
      kind: "module" as const,
      bytes: new TextEncoder().encode("export default 1;"),
    };
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
      }),
      "native",
    );
    const accepted = { admissionConfiguration: configuration, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: { revision: 1, files: [sourceFile], dependencies: acceptedFiles },
          assets: { revision: 1, assets: [] },
        },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const assessed: unknown[] = [];
    const host = {
      acceptedSnapshot: () => ({ accepted, derivationContextId: "old" }),
      authoring: {
        assess: async (request: { source: unknown }) => {
          assessed.push(request.source);
          throw new Error("stop");
        },
      },
    } as unknown as ProjectAuthoringHostV2;
    const capture = {
      revision: {},
      assets: { revision: 1, assets: [] },
      source: {
        revision: 1,
        files: [sourceFile],
        dependencies: [file('{"dependencies":{"evil":"^1.0.0"}}')],
      },
    };
    await expect(
      admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        installedAuthorityChanged: true,
        context: async () => ({ id: "new", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
        workspace: { capture, snapshotter: {} } as never,
      }),
    ).rejects.toThrow("stop");
    expect(assessed).toEqual([{ revision: 1, files: [sourceFile], dependencies: acceptedFiles }]);
  });

  // A held start's session may have kept a dependency change no revision records (design
  // held-start-repair stage 4): a repair records the installed files it was assessed under.
  it("records a held start's installed dependency files in a repair candidate", async () => {
    const file = (text: string) => ({
      path: "package.json",
      kind: "dependency" as const,
      bytes: new TextEncoder().encode(text),
    });
    const installed = [file('{"dependencies":{"greet":"2.0.0"}}')];
    const sourceFile = {
      path: "src/App.tsx",
      kind: "module" as const,
      bytes: new TextEncoder().encode("export default 1;"),
    };
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
      }),
      "native",
    );
    const accepted = { admissionConfiguration: configuration, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: {
            revision: 1,
            files: [sourceFile],
            dependencies: [file('{"dependencies":{"greet":"1.0.0"}}')],
          },
          assets: { revision: 1, assets: [] },
        },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const assessed: unknown[] = [];
    const host = {
      acceptedSnapshot: () => ({ accepted, derivationContextId: "old" }),
      authoring: {
        assess: async (request: { source: unknown }) => {
          assessed.push(request.source);
          throw new Error("stop");
        },
      },
    } as unknown as ProjectAuthoringHostV2;
    const capture = {
      revision: {},
      assets: { revision: 1, assets: [] },
      source: {
        revision: 1,
        files: [sourceFile],
        dependencies: [file('{"dependencies":{"greet":"3.0.0"}}')],
      },
    };
    await expect(
      admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        installedAuthorityChanged: true,
        context: async () => ({ id: "new", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
        workspace: { capture, snapshotter: {} } as never,
        repair: true,
        dependencies: installed,
      }),
    ).rejects.toThrow("stop");
    expect(assessed).toEqual([{ revision: 1, files: [sourceFile], dependencies: installed }]);
  });

  // #1125: a save made while stopped that the new context refuses does not hold the upgrade.
  it("admits the accepted source alone when a differing folder capture refuses", async () => {
    const module = (text: string) => ({
      path: "src/app.tsx",
      kind: "module" as const,
      bytes: new TextEncoder().encode(text),
    });
    const acceptedFile = module("export default 1;");
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
      }),
      "native",
    );
    const accepted = { admissionConfiguration: configuration, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: { revision: 1, files: [acceptedFile] },
          assets: { revision: 1, assets: [] },
        },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    // A gate refusal carries its assessment; a preparation refusal (an unresolved import, as
    // reported) carries only its diagnostics.
    const unresolved = { code: "KST_UNRESOLVED_IMPORT", fault: "user", message: "./missing" };
    const refusal = (text: string, stage: "gate" | "preparation") =>
      stage === "gate"
        ? { kind: "refused", assessment: { assessment: { diagnostics: [] } }, text }
        : { kind: "refused", stage: "preparation", diagnostics: [unresolved], text };
    const run = async (
      saved: string,
      acceptedAnswer: "ready" | "refused",
      stage: "gate" | "preparation" = "gate",
    ) => {
      const assessed: string[] = [];
      const verified: unknown[] = [];
      const host = {
        acceptedSnapshot: () => ({ accepted, derivationContextId: "old" }),
        authoring: {
          assess: async (request: { source: { files: { bytes: Uint8Array }[] } }) => {
            const text = new TextDecoder().decode(request.source.files[0]!.bytes);
            assessed.push(text);
            return text === "export default 1;" && acceptedAnswer === "ready"
              ? { kind: "ready", candidate: { text, prepared: preparedSuccessor() } }
              : refusal(text, stage);
          },
          commit: async (candidate: unknown) => {
            throw Object.assign(new Error("committed"), { candidate });
          },
        },
      } as unknown as ProjectAuthoringHostV2;
      const outcome = await admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        installedAuthorityChanged: true,
        context: async () => ({ id: "new", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
        workspace: {
          capture: {
            revision: {},
            source: { revision: 1, files: [module(saved)] },
            assets: { revision: 1, assets: [] },
          },
          snapshotter: { verifyCurrent: async (revision: unknown) => verified.push(revision) },
        } as never,
      }).catch((error: unknown) => error);
      return { assessed, verified, outcome };
    };
    // The refused save differs: the accepted source is assessed alone and committed, and the
    // capture is not verified current, since it is not what commits.
    const differing = await run("export default 'saved';", "ready");
    expect(differing.assessed).toEqual(["export default 'saved';", "export default 1;"]);
    expect(differing.verified).toEqual([]);
    expect(differing.outcome).toMatchObject({
      message: "committed",
      candidate: { text: "export default 1;" },
    });
    // Both refuse: the capture's refusal names the folder to repair.
    const both = await run("export default 'saved';", "refused");
    expect(both.outcome).toMatchObject({ kind: "refused", text: "export default 'saved';" });
    // The folder holds the accepted source: one assessment, its refusal.
    const same = await run("export default 1;", "refused");
    expect(same.assessed).toEqual(["export default 1;"]);
    expect(same.outcome).toMatchObject({ kind: "refused", text: "export default 1;" });
    // A preparation refusal of the save falls back the same way.
    const unimported = await run("import { x } from './missing';", "ready", "preparation");
    expect(unimported.assessed).toEqual(["import { x } from './missing';", "export default 1;"]);
    expect(unimported.verified).toEqual([]);
    expect(unimported.outcome).toMatchObject({
      message: "committed",
      candidate: { text: "export default 1;" },
    });
    // Both refuse: the save's preparation refusal is the answer, with its diagnostics.
    const unimportedBoth = await run("import { x } from './missing';", "refused", "preparation");
    expect(unimportedBoth.outcome).toMatchObject({
      kind: "refused",
      stage: "preparation",
      diagnostics: [unresolved],
      text: "import { x } from './missing';",
    });
    // The accepted source itself refuses at preparation (a dependency changed under it): one
    // assessment, and its refusal is thrown with its coded rows, which the start reports.
    const brokenAccepted = await run("export default 1;", "refused", "preparation");
    expect(brokenAccepted.assessed).toEqual(["export default 1;"]);
    expect(brokenAccepted.verified).toEqual([]);
    expect(brokenAccepted.outcome).toEqual({
      kind: "refused",
      stage: "preparation",
      diagnostics: [unresolved],
      text: "export default 1;",
    });
  });

  // A partition change keeps the context: the drift alone upgrades.
  it("upgrades an established drift under an equal context as a library revision", async () => {
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
      }),
      "native",
    );
    const accepted = { admissionConfiguration: configuration, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: { revision: 1, files: [] },
          assets: { revision: 1, assets: [] },
        },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const assessed: unknown[] = [];
    const host = {
      acceptedSnapshot: () => ({ accepted, derivationContextId: "same" }),
      authoring: {
        assess: async (request: {
          kind: string;
          libraryChange?: unknown;
          startupConfiguration?: unknown;
        }) => {
          assessed.push({
            kind: request.kind,
            libraryChange: request.libraryChange,
            startupConfiguration: request.startupConfiguration,
          });
          throw new Error("stop");
        },
      },
    } as unknown as ProjectAuthoringHostV2;
    await expect(
      admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        installedAuthorityChanged: true,
        context: async () => ({ id: "same", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("stop");
    // An installed-authority start recovers its head afterwards: its facts are not kept.
    expect(assessed).toEqual([
      {
        kind: "project-upgrade",
        libraryChange: ["helm", "catalog"],
        startupConfiguration: undefined,
      },
    ]);
  });

  it("marks a changed configuration's upgrade as a startup configuration, so its facts are kept", async () => {
    const base = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
    };
    const previous = admissionConfigurationForConfiguration(
      validateKarstConfiguration(base),
      "native",
    );
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({ ...base, delivery: { authoredSourceMaps: true } }),
      "native",
    );
    expect(configuration).not.toEqual(previous);
    const accepted = { admissionConfiguration: previous, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: { source: { revision: 1, files: [] }, assets: { revision: 1, assets: [] } },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const assessed: unknown[] = [];
    const host = {
      acceptedSnapshot: () => ({ accepted, derivationContextId: "old" }),
      authoring: {
        assess: async (request: { kind: string; startupConfiguration?: unknown }) => {
          assessed.push({ kind: request.kind, startupConfiguration: request.startupConfiguration });
          throw new Error("stop");
        },
      },
    } as unknown as ProjectAuthoringHostV2;
    await expect(
      admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        context: async () => ({ id: "new", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("stop");
    expect(assessed).toEqual([{ kind: "project-upgrade", startupConfiguration: true }]);
  });

  it("fails a start held after commit with its diagnostics; the next start finds the configuration admitted", async () => {
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
      }),
      "native",
    );
    const accepted = { admissionConfiguration: configuration, acceptedRevisionId: "apr2_b3:1" };
    const history = {
      accepted: () => accepted,
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: { revision: 1, files: [] },
          assets: { revision: 1, assets: [] },
        },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const held = {
      kind: "held-after-commit",
      stage: "settlement",
      accepted: { kind: "accepted", accepted },
      work: {},
      diagnostics: [
        {
          code: "KST_AUTHORING_COORDINATION_FAILED",
          fault: "system",
          message: "settlement failed after acceptance",
        },
      ],
    };
    const host = {
      acceptedSnapshot: () => ({ accepted, derivationContextId: "same" }),
      authoring: {
        assess: async () => ({ kind: "ready", candidate: { prepared: preparedSuccessor() } }),
        commit: async () => held,
      },
    } as unknown as ProjectAuthoringHostV2;
    const start = (installedAuthorityChanged?: true) =>
      admitProjectStartupConfigurationV1({
        history,
        host,
        configuration,
        ...(installedAuthorityChanged === undefined ? {} : { installedAuthorityChanged }),
        context: async () => ({ id: "same", admissionConfiguration: configuration }) as never,
        signal: new AbortController().signal,
      });
    await expect(start(true)).rejects.toBe(held);
    // History holds the requested configuration, so the next start returns at once.
    await expect(start()).resolves.toBe(accepted);
  });

  it("names a start's origin: karst for a new context alone, folder for folder or configuration edits, library for drift", async () => {
    const base = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
    };
    const configuration = admissionConfigurationForConfiguration(
      validateKarstConfiguration(base),
      "native",
    );
    const edited = admissionConfigurationForConfiguration(
      validateKarstConfiguration({ ...base, delivery: { authoredSourceMaps: true } }),
      "native",
    );
    const stop = new Error("stop at commit");
    /** The origin the start commits with, from the head's context `old`. */
    const originOf = async (start: {
      readonly accepted?: typeof configuration;
      readonly requested?: typeof configuration;
      readonly context: string;
      readonly paths?: readonly string[];
      readonly repair?: true;
    }) => {
      const accepted = {
        admissionConfiguration: start.accepted ?? configuration,
        acceptedRevisionId: "apr2_b3:1",
      };
      const history = {
        accepted: () => accepted,
        loadAcceptedRevision: async () => ({
          kind: "loaded",
          material: { source: { revision: 1, files: [] }, assets: { revision: 1, assets: [] } },
        }),
      } as unknown as NativeAcceptedProjectHistory;
      const origins: unknown[] = [];
      const host = {
        acceptedSnapshot: () => ({ accepted, derivationContextId: "old" }),
        authoring: {
          assess: async () => ({
            kind: "ready",
            candidate: { prepared: preparedSuccessor(start.paths) },
          }),
          commit: async (
            _candidate: unknown,
            _confirmation: unknown,
            _signal: unknown,
            origin: unknown,
          ) => {
            origins.push(origin);
            throw stop;
          },
        },
      } as unknown as ProjectAuthoringHostV2;
      const requested = start.requested ?? configuration;
      await expect(
        admitProjectStartupConfigurationV1({
          history,
          host,
          configuration: requested,
          ...(start.context === "old" && requested !== configuration
            ? {}
            : { installedAuthorityChanged: true as const }),
          context: async () => ({ id: start.context, admissionConfiguration: requested }) as never,
          signal: new AbortController().signal,
          ...(start.repair === undefined ? {} : { repair: start.repair }),
        }),
      ).rejects.toBe(stop);
      return origins;
    };
    // Revisions 1-7 of the observed project: nothing changed but Karst's derivation context.
    expect(await originOf({ context: "new" })).toEqual(["karst"]);
    // Dependency files beside the new context are Karst's; any other path is the folder's.
    expect(await originOf({ context: "new", paths: ["package.json", "pnpm-lock.yaml"] })).toEqual([
      "karst",
    ]);
    expect(await originOf({ context: "new", paths: ["package.json", "src/app.tsx"] })).toEqual([
      "folder",
    ]);
    // Folder edits made while stopped, under the new context.
    expect(await originOf({ context: "new", paths: ["src/app.tsx"] })).toEqual(["folder"]);
    // A karst.config.json edit alone.
    expect(await originOf({ context: "old", requested: edited })).toEqual(["folder"]);
    // Partition drift under an equal context and configuration: a library revision.
    expect(await originOf({ context: "old" })).toEqual(["library"]);
    // A held start's repair save.
    expect(await originOf({ context: "new", repair: true })).toEqual(["folder"]);
  });

  it("names a karst upgrade's origin: karst for the dependency files it wrote, folder beside another path", () => {
    const candidate = (paths: readonly string[]) =>
      ({ prepared: preparedSuccessor(paths) }) as unknown as Parameters<
        typeof releaseUpgradeOriginV1
      >[0];
    const change = {
      contextChanged: true,
      dependenciesChanged: true,
      configurationChanged: false,
      libraryChanged: false,
    };
    // The upgrade rewrote the dependency files under the new release's context.
    expect(releaseUpgradeOriginV1(candidate(["package.json", "pnpm-lock.yaml"]), change)).toBe(
      "karst",
    );
    // Rewritten dependency files alone, under the same context, are still Karst's.
    expect(
      releaseUpgradeOriginV1(candidate(["package.json"]), { ...change, contextChanged: false }),
    ).toBe("karst");
    // A source edit made while stopped beside them is the folder's.
    expect(releaseUpgradeOriginV1(candidate(["package.json", "src/app.tsx"]), change)).toBe(
      "folder",
    );
    expect(releaseUpgradeOriginV1(candidate([]), { ...change, configurationChanged: true })).toBe(
      "folder",
    );
    // A library link change alone.
    expect(
      releaseUpgradeOriginV1(candidate([]), {
        ...change,
        contextChanged: false,
        dependenciesChanged: false,
        libraryChanged: true,
      }),
    ).toBe("library");
  });
});

/**
 * A folder project whose head was accepted under an older context: the folder's text is the one
 * module's source. `current` is what the folder holds now; a capture names its revision, and
 * `verifyCurrent` compares it with the folder.
 */
function heldFolderFixture(acceptedText: string) {
  const module = (text: string) => ({
    path: "src/app.tsx",
    kind: "module" as const,
    bytes: new TextEncoder().encode(text),
  });
  const configuration = admissionConfigurationForConfiguration(
    validateKarstConfiguration({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["source-edit"], instructionSet: ["brief"] },
    }),
    "native",
  );
  const head = { sessionId: "s", walEpoch: "e", seq: 0, projectId: "." };
  let accepted = {
    admissionConfiguration: configuration,
    acceptedRevisionId: "apr2_b3:0",
    acceptedRecordId: "rec:0",
    head,
    derivationAuthority: { derivationContextId: "old" },
  };
  const history = {
    accepted: () => accepted,
    loadAcceptedRevision: async () => ({
      kind: "loaded",
      material: {
        source: { revision: 1, files: [module(acceptedText)] },
        assets: { revision: 1, assets: [] },
      },
    }),
  } as unknown as NativeAcceptedProjectHistory;
  const folder = { current: acceptedText, revision: 0 };
  const capture = (): CapturedProjectWorkspace =>
    ({
      revision: { text: folder.current, revision: folder.revision },
      source: { revision: 1, files: [module(folder.current)] },
      assets: { revision: 1, assets: [] },
      work: {},
    }) as never;
  /** The next verification's outcome, other than current/changed, when a test sets one. */
  let verification: { kind: string } | undefined;
  const snapshotter = {
    verifyCurrent: async (revision: { revision: number }) => {
      const outcome = verification ?? {
        kind: revision.revision === folder.revision ? "current" : "changed",
      };
      verification = undefined;
      return { outcome, work: {} };
    },
  };
  const save = (text: string) => {
    folder.current = text;
    folder.revision += 1;
  };
  const assessed: { kind: string; text: string; libraryChange?: unknown }[] = [];
  const committed: string[] = [];
  /** The confirmation each commit carried. */
  const confirmations: unknown[] = [];
  /** Runs once per assessment, before it answers; a test saves here to supersede a capture. */
  let duringAssessment: (text: string) => void = () => undefined;
  /** The next commit lands and its settlement fails (held after commit). */
  let heldAfterCommit = false;
  /** A dependency change kept a new state: source written for it ("new dependencies") passes. */
  let dependenciesKept = false;
  const moveHead = (seq: number) => {
    accepted = {
      ...accepted,
      acceptedRevisionId: `apr2_b3:${String(seq)}`,
      acceptedRecordId: `rec:${String(seq)}`,
      head: { ...head, seq },
      derivationAuthority: { derivationContextId: "new" },
    };
  };
  const host = {
    acceptedSnapshot: () => ({
      accepted: { acceptedRevisionId: accepted.acceptedRevisionId },
      head: accepted.head,
      derivationContextId: accepted.derivationAuthority.derivationContextId,
    }),
    inspection: async () => ({ kind: "available" }),
    authoring: {
      assess: async (request: {
        kind: string;
        libraryChange?: unknown;
        source: { files: { bytes: Uint8Array }[] };
      }) => {
        const text = new TextDecoder().decode(request.source.files[0]!.bytes);
        assessed.push({
          kind: request.kind,
          text,
          ...(request.libraryChange === undefined ? {} : { libraryChange: request.libraryChange }),
        });
        duringAssessment(text);
        if (text.includes("confirm"))
          return {
            kind: "confirmation-required",
            candidate: {
              text,
              prepared: preparedSuccessor(),
              gate: {
                kind: "confirmation-required",
                assessment: { assessmentId: `aa2_b3:${text}`, reasons: ["removals"] },
              },
            },
          };
        return text.includes("broken") && !(dependenciesKept && text.includes("new dependencies"))
          ? {
              kind: "refused",
              stage: "preparation",
              diagnostics: [{ code: "KST_TYPE_ERROR", fault: "user", message: text }],
            }
          : { kind: "ready", candidate: { text, prepared: preparedSuccessor() } };
      },
      commit: async (candidate: { text: string }, confirmation: unknown) => {
        committed.push(candidate.text);
        confirmations.push(confirmation);
        moveHead(committed.length);
        return heldAfterCommit
          ? {
              kind: "held-after-commit",
              accepted: { accepted },
              diagnostics: [{ code: "KST_SOURCE_INSTALL_HELD", fault: "user" }],
            }
          : { kind: "accepted", accepted };
      },
    },
  } as unknown as ProjectAuthoringHostV2;
  const admit = (
    workspace: CapturedProjectWorkspace,
    signal: AbortSignal,
    awaitConfirmation?: StartupConfirmationWaitV1,
  ) =>
    admitProjectStartupConfigurationV1({
      history,
      host,
      configuration,
      installedAuthorityChanged: true,
      context: async () => ({ id: "new", admissionConfiguration: configuration }) as never,
      signal,
      workspace: { capture: workspace, snapshotter: snapshotter as never },
      repair: true,
      ...(awaitConfirmation === undefined ? {} : { awaitConfirmation }),
    });
  return {
    history,
    capture,
    save,
    admit,
    assessed,
    committed,
    confirmations,
    duringAssessment: (hook: (text: string) => void) => {
      duringAssessment = hook;
    },
    holdAfterCommit: () => {
      heldAfterCommit = true;
    },
    moveHead,
    keepDependencies: () => {
      dependenciesKept = true;
    },
    verifyAs: (outcome: { kind: string }) => {
      verification = outcome;
    },
  };
}

/** A capture loop over `fixture`, driven by `observed()`; the start refused the accepted source. */
function heldFolderLoop(fixture: ReturnType<typeof heldFolderFixture>) {
  const listeners = new Set<() => void>();
  const refusals: unknown[] = [];
  const captured: string[] = [];
  /** Each confirmation request the loop published, and null where one ended. */
  const awaiting: (HeldStartConfirmationPendingV1<unknown> | null)[] = [];
  /** Whether each ended request was answered (true) or withdrawn (false). */
  const ended: boolean[] = [];
  const abort = new AbortController();
  const external = new Set<{
    interrupt(): void;
    changed(outcome: Promise<unknown>): void;
  }>();
  /** The repair section a dependency change and each attempt hold. */
  const section = createRepairSectionV1();
  /** Order of attempt ends and locked dependency changes. */
  const order: string[] = [];
  /** While set, each attempt waits for it inside the section before it admits. */
  let paused: Promise<void> | undefined;
  const repaired = repairHeldFolderStartV1<unknown>({
    external: (listener) => {
      external.add(listener);
      return () => external.delete(listener);
    },
    section,
    recordOf: (accepted) => (accepted as { acceptedRecordId: string }).acceptedRecordId,
    awaiting: (pending, answered) => {
      awaiting.push(pending);
      if (pending === null) ended.push(answered === true);
    },
    refused: fixture.capture(),
    observe: (changed) => {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    capture: async () => {
      const capture = fixture.capture();
      captured.push(new TextDecoder().decode(capture.source.files[0]!.bytes));
      return capture;
    },
    admit: async (capture, signal, awaitConfirmation) => {
      await paused;
      try {
        return await fixture.admit(capture, signal, awaitConfirmation);
      } finally {
        order.push("attempt");
      }
    },
    acceptedRecord: () => fixture.history.accepted()?.acceptedRecordId,
    refusedAttempt: (error) => refusals.push(error),
    signal: abort.signal,
  });
  // Settled until the test drives it; a rejection is read by the test.
  repaired.catch(() => undefined);
  return {
    repaired,
    refusals,
    captured,
    awaiting,
    ended,
    abort,
    listeners,
    save: (text: string) => {
      fixture.save(text);
      for (const listener of listeners) listener();
    },
    /** A dependency change admitted while held, whose outcome the test settles. */
    dependencyChange: () => {
      let settle!: (outcome: unknown) => void;
      const outcome = new Promise<unknown>((resolve) => {
        settle = resolve;
      });
      for (const listener of external) listener.changed(outcome);
      return settle;
    },
    /**
     * A dependency change as the runtime runs one: it interrupts the repair, then registers and
     * settles inside the repair section.
     */
    lockedChange: (run: (settle: (outcome: unknown) => void) => Promise<void>) => {
      for (const listener of external) listener.interrupt();
      return section(async () => {
        let settle!: (outcome: unknown) => void;
        const outcome = new Promise<unknown>((resolve) => {
          settle = resolve;
        });
        for (const listener of external) listener.changed(outcome);
        await run(settle);
        order.push("change");
      });
    },
    /** Holds each attempt inside the section until the returned release. */
    pauseAttempts: () => {
      let release!: () => void;
      paused = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        paused = undefined;
        release();
      };
    },
    order,
    external,
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `karst confirm` for exactly the candidate `pending` asks about. */
const confirmOf = (pending: HeldStartConfirmationPendingV1<unknown>) => ({
  patchId: pending.request.assessmentId,
  candidateKey: pending.request.candidateKey,
});

describe("held start repair", () => {
  it("admits a repair candidate as the upgrade successor", async () => {
    const fixture = heldFolderFixture("export default 'accepted';");
    const signal = new AbortController().signal;
    // A refused candidate throws its rows and commits nothing. It differs from the accepted
    // source, yet the accepted source is not re-checked: the start already refused it here.
    fixture.save("export default 'still broken';");
    await expect(fixture.admit(fixture.capture(), signal)).rejects.toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TYPE_ERROR", message: "export default 'still broken';" }],
    });
    expect(fixture.assessed).toEqual([
      { kind: "project-upgrade", text: "export default 'still broken';" },
    ]);
    expect(fixture.committed).toEqual([]);
    // A passing candidate commits as the head's upgrade, with no library change.
    fixture.save("export default 'repaired';");
    const upgraded = await fixture.admit(fixture.capture(), signal);
    expect(fixture.committed).toEqual(["export default 'repaired';"]);
    expect(fixture.assessed.at(-1)).toEqual({
      kind: "project-upgrade",
      text: "export default 'repaired';",
    });
    expect(upgraded).toMatchObject({ head: { seq: 1 } });
  });

  it("does not commit a capture superseded during the assessment", async () => {
    const fixture = heldFolderFixture("export default 'accepted';");
    fixture.save("export default 'first';");
    const stale = fixture.capture();
    fixture.duringAssessment(() => fixture.save("export default 'second';"));
    await expect(fixture.admit(stale, new AbortController().signal)).rejects.toBeInstanceOf(
      StartupCaptureStaleError,
    );
    expect(fixture.committed).toEqual([]);
  });

  it("repairs a held folder start from the first passing save, one capture at a time", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    // The folder still holds the refused source: it is captured once and not assessed again.
    expect(loop.captured).toEqual(["export default 'broken accepted';"]);
    expect(fixture.assessed).toEqual([]);
    // A save that still refuses answers with its own rows.
    loop.save("export default 'still broken';");
    await settled();
    expect(loop.refusals).toMatchObject([
      { kind: "refused", diagnostics: [{ message: "export default 'still broken';" }] },
    ]);
    // A save during the next assessment makes that commit stale; the newer capture commits.
    fixture.duringAssessment((text) => {
      if (text === "export default 'first repair';") loop.save("export default 'second repair';");
    });
    loop.save("export default 'first repair';");
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(fixture.committed).toEqual(["export default 'second repair';"]);
    expect(loop.refusals).toHaveLength(1);
    expect(loop.listeners.size).toBe(0);
  });

  it("ends a held folder repair when its start closes", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const abort = new AbortController();
    const repaired = repairHeldFolderStartV1({
      refused: fixture.capture(),
      observe: () => () => undefined,
      capture: async () => fixture.capture(),
      admit: fixture.admit,
      acceptedRecord: () => fixture.history.accepted()?.acceptedRecordId,
      recordOf: () => undefined,
      refusedAttempt: () => undefined,
      signal: abort.signal,
    });
    const reason = new Error("closed");
    abort.abort(reason);
    await expect(repaired).rejects.toBe(reason);
    expect(fixture.committed).toEqual([]);
  });

  it("ends a held folder repair whose attempt committed and then failed to settle", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    fixture.holdAfterCommit();
    loop.save("export default 'repaired';");
    // History holds the new head: the failure ends the loop instead of reading as a refusal.
    await expect(loop.repaired).rejects.toMatchObject({ kind: "held-after-commit" });
    expect(fixture.committed).toEqual(["export default 'repaired';"]);
    expect(loop.refusals).toEqual([]);
    expect(loop.listeners.size).toBe(0);
  });

  it("ends a held folder repair when the head moves under it", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    // A revision the loop did not commit (a dependency transaction's) moves the head.
    fixture.moveHead(1);
    loop.save("export default 'repaired';");
    await expect(loop.repaired).rejects.toThrow("accepted head moved");
    expect(fixture.assessed).toEqual([]);
    expect(fixture.committed).toEqual([]);
  });

  // Design held-start-repair stage 4: a dependency change admitted while held hands the hold the
  // revision it committed, and the loop ends with it instead of failing on the moved head.
  it("lifts a held folder repair with the revision a dependency change committed", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    const settle = loop.dependencyChange();
    // The change commits before the loop reads its outcome: the moved head is no failure.
    fixture.moveHead(1);
    loop.save("export default 'still broken';");
    await settled();
    const upgrade = fixture.history.accepted();
    settle(upgrade);
    await expect(loop.repaired).resolves.toBe(upgrade);
    expect(fixture.assessed).toEqual([]);
    expect(fixture.committed).toEqual([]);
    expect(loop.external.size).toBe(0);
  });

  it("lifts a held folder repair on the head itself when a dependency change hands it over", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    // The change restored the head's own context: no revision, the head serves.
    const head = fixture.history.accepted();
    loop.dependencyChange()(head);
    await expect(loop.repaired).resolves.toBe(head);
    expect(fixture.committed).toEqual([]);
  });

  it("assesses the last refused save again once a dependency change keeps a new state", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'broken until new dependencies';");
    await settled();
    expect(loop.refusals).toHaveLength(1);
    // A change that refuses nothing it knows about leaves the skip in place.
    loop.dependencyChange()(undefined);
    await settled();
    expect(fixture.assessed).toHaveLength(1);
    // A kept state is a new context: the same content is assessed again, and passes under it.
    fixture.keepDependencies();
    loop.dependencyChange()("reassess");
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(fixture.committed).toEqual(["export default 'broken until new dependencies';"]);
    expect(loop.refusals).toHaveLength(1);
  });

  // Review of stage 4: a hand-over names the revision the start resumes on; one the head is not
  // is no repair.
  it("fails as a moved head when a dependency change hands over a revision the head is not", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    const head = fixture.history.accepted();
    fixture.moveHead(2);
    loop.dependencyChange()(head);
    await expect(loop.repaired).rejects.toThrow("the accepted head moved");
    expect(fixture.committed).toEqual([]);
  });

  // A repair attempt is one gate mutation: a dependency change cannot install a new state between
  // its assessment and its commit.
  it("holds a dependency change until the repair attempt in flight ends", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    const release = loop.pauseAttempts();
    loop.save("export default 'still broken';");
    await settled();
    const change = loop.lockedChange(async (settle) => settle(undefined));
    await settled();
    expect(loop.order).toEqual([]);
    release();
    await change;
    expect(loop.order).toEqual(["attempt", "change"]);
    expect(loop.refusals).toHaveLength(1);
  });

  it("lifts on a hand-over made while the next attempt waited for the repair section", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    let commit!: () => void;
    const committing = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const change = loop.lockedChange(async (settle) => {
      await committing;
      fixture.moveHead(1);
      settle(fixture.history.accepted());
    });
    loop.save("export default 'repaired';");
    await settled();
    commit();
    await change;
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    // The save waited for the section and found the hand-over: it was never admitted.
    expect(fixture.assessed).toEqual([]);
    expect(fixture.committed).toEqual([]);
  });

  it("withdraws a waiting confirmation when a dependency change interrupts the repair", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'confirm';");
    await settled();
    expect(loop.awaiting).toHaveLength(1);
    await loop.lockedChange(async (settle) => settle(undefined));
    expect(loop.ended).toEqual([false]);
    expect(loop.order.slice(0, 2)).toEqual(["attempt", "change"]);
  });

  it("retries a capture whose attempt failed as a system fault on the next save of it", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    // The folder verification held: no fault of the save, and not a stale capture either, so
    // the loop reports it and waits instead of capturing again at once.
    fixture.verifyAs({ kind: "held" });
    loop.save("export default 'repaired';");
    await settled();
    expect(loop.refusals).toHaveLength(1);
    expect(isRepairableStartupRefusal(loop.refusals[0])).toBe(false);
    expect(fixture.assessed).toHaveLength(1);
    // The next observation retries the same content: it was never judged.
    loop.save("export default 'repaired';");
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(fixture.committed).toEqual(["export default 'repaired';"]);
  });

  it("captures again when the folder was mid-save at verification", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    // An unstable snapshot is usually the person saving during the scan: a stale capture.
    fixture.verifyAs({ kind: "transient-failure", reason: "unstable-snapshot" } as never);
    loop.save("export default 'repaired';");
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(loop.refusals).toEqual([]);
    expect(fixture.assessed).toHaveLength(2);
  });

  it("reports a verification that failed to read the folder as a fault, not a stale capture", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    fixture.verifyAs({ kind: "transient-failure", reason: "file-io" } as never);
    loop.save("export default 'repaired';");
    await settled();
    expect(loop.refusals).toMatchObject([{ kind: "transient-failure", reason: "file-io" }]);
    expect(fixture.assessed).toHaveLength(1);
    expect(fixture.committed).toEqual([]);
  });

  it("words a stale start capture's hold as a capture assessed again, not a refusal", () => {
    const refused = projectStartupUpgradeHeld(
      "installed-dependencies",
      [{ code: "KST_TYPE_ERROR" }],
      undefined,
    );
    expect(refused.message).toContain("does not pass");
    const stale = projectStartupUpgradeHeld("installed-dependencies", [], undefined);
    expect(stale.message).not.toContain("does not pass");
    expect(stale.message).toContain("changed while the start assessed it");
  });

  it("parks a start only on an assessment refusal or a stale capture", () => {
    expect(
      isRepairableStartupRefusal({ kind: "refused", diagnostics: [{ code: "KST_TYPE_ERROR" }] }),
    ).toBe(true);
    expect(isRepairableStartupRefusal(new StartupCaptureStaleError({ kind: "changed" }))).toBe(
      true,
    );
    // A Karst fault (the preparer's roster mismatch, a TypeError) is a system fault, not a hold.
    expect(isRepairableStartupRefusal(new TypeError("roster mismatch"))).toBe(false);
    // A held assessment, as the authoring coordinator answers a Karst fault.
    expect(
      isRepairableStartupRefusal({
        kind: "held",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED", fault: "system" }],
      }),
    ).toBe(false);
    expect(isRepairableStartupRefusal({ kind: "cold-required", reason: "x" })).toBe(false);
  });

  it("parks a start whose candidate asks for a confirmation it cannot wait for", async () => {
    const fixture = heldFolderFixture("export default 'accepted';");
    fixture.save("export default 'confirm';");
    const error = await fixture
      .admit(fixture.capture(), new AbortController().signal)
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(StartupConfirmationRequiredError);
    expect(error).toMatchObject({ reasons: ["removals"] });
    expect(isRepairableStartupRefusal(error)).toBe(true);
    expect(fixture.committed).toEqual([]);
    const hold = projectStartupUpgradeHeld("admission-configuration", [], error, ["removals"]);
    expect(hold.message).toContain("asks for a confirmation (removals)");
    expect(hold.message).not.toContain("does not pass");
  });

  it("asks for a held repair's confirmation and commits the confirmed candidate", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'confirm';");
    await settled();
    // Unanswered, the candidate waits: no refusal, no commit.
    expect(loop.awaiting).toHaveLength(1);
    const pending = loop.awaiting[0]!;
    expect(pending.request).toMatchObject({
      assessmentId: "aa2_b3:export default 'confirm';",
      reasons: ["removals"],
      candidateKey: { head: { seq: 0 }, derivationFingerprint: "new" },
    });
    expect(loop.refusals).toEqual([]);
    expect(fixture.committed).toEqual([]);
    // `karst confirm` for another candidate is stale and leaves this one waiting.
    const { assessmentId, candidateKey } = pending.request;
    await expect(pending.answer({ patchId: "aa2_b3:other", candidateKey })).resolves.toEqual({
      kind: "stale",
    });
    await expect(
      pending.answer({
        patchId: assessmentId,
        candidateKey: { ...candidateKey, head: { ...candidateKey.head, seq: 7 } },
      }),
    ).resolves.toEqual({ kind: "stale" });
    expect(loop.awaiting).toHaveLength(1);
    // The person confirms: the candidate commits with that confirmation as the upgrade.
    await expect(pending.answer({ patchId: assessmentId, candidateKey })).resolves.toMatchObject({
      kind: "accepted",
      accepted: { head: { seq: 1 } },
    });
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(loop.awaiting.at(-1)).toBeNull();
    expect(loop.ended).toEqual([true]);
    expect(fixture.committed).toEqual(["export default 'confirm';"]);
    expect(fixture.confirmations).toEqual([{ assessmentId, confirmationId: assessmentId }]);
    // An answer after the wait ended is stale.
    await expect(pending.answer({ patchId: assessmentId, candidateKey })).resolves.toEqual({
      kind: "stale",
    });
  });

  it("withdraws a held repair's confirmation request when its start closes", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'confirm';");
    await settled();
    const pending = loop.awaiting[0]!;
    const reason = new Error("closed");
    loop.abort.abort(reason);
    await expect(loop.repaired).rejects.toBe(reason);
    expect(loop.ended).toEqual([false]);
    await expect(pending.answer(confirmOf(pending))).resolves.toEqual({ kind: "stale" });
    expect(fixture.committed).toEqual([]);
    expect(loop.listeners.size).toBe(0);
  });

  it("withdraws a held repair's confirmation request when a newer save arrives", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'confirm';");
    await settled();
    const first = loop.awaiting[0]!;
    // A newer save withdraws the request; the newer capture is admitted instead.
    loop.save("export default 'repaired';");
    await expect(loop.repaired).resolves.toMatchObject({ head: { seq: 1 } });
    expect(loop.awaiting).toEqual([first, null]);
    expect(loop.ended).toEqual([false]);
    await expect(first.answer(confirmOf(first))).resolves.toEqual({ kind: "stale" });
    expect(fixture.committed).toEqual(["export default 'repaired';"]);
    expect(fixture.confirmations).toEqual([undefined]);
    expect(loop.refusals).toEqual([]);
  });

  it("asks again when the folder changed between the request and the answer", async () => {
    const fixture = heldFolderFixture("export default 'broken accepted';");
    const loop = heldFolderLoop(fixture);
    await settled();
    loop.save("export default 'confirm';");
    await settled();
    // The folder changes without an observation yet: verification after the answer finds it.
    fixture.save("export default 'confirm again';");
    const first = loop.awaiting[0]!;
    await expect(first.answer(confirmOf(first))).resolves.toEqual({ kind: "stale" });
    await settled();
    expect(fixture.committed).toEqual([]);
    expect(loop.awaiting.at(-1)).toMatchObject({
      request: { assessmentId: "aa2_b3:export default 'confirm again';" },
    });
  });
});

describe("dependency revision admission", () => {
  const fixture = (held?: readonly unknown[], failed?: readonly unknown[]) => {
    const accepted = { acceptedRevisionId: "apr2_b3:1" };
    const order: string[] = [];
    const origins: unknown[] = [];
    const history = {
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: { source: { revision: 1, files: [] }, assets: { revision: 1, assets: [] } },
      }),
    } as unknown as NativeAcceptedProjectHistory;
    const host = {
      acceptedSnapshot: () => ({ accepted }),
      authoring: {
        assess: async () => ({ kind: "ready", candidate: {} }),
        commit: async (
          _candidate: unknown,
          _confirmation: unknown,
          _signal: unknown,
          origin: unknown,
        ) => {
          order.push("commit");
          origins.push(origin);
          if (failed !== undefined) return { kind: "held", diagnostics: failed };
          return held === undefined
            ? { kind: "accepted", accepted }
            : {
                kind: "held-after-commit",
                stage: "settlement",
                diagnostics: held,
                accepted: { kind: "accepted", accepted },
              };
        },
      },
    } as unknown as ProjectAuthoringHostV2;
    return {
      order,
      origins,
      input: {
        history,
        host,
        files: [],
        context: async () => ({}) as never,
        diagnostic: (row: unknown) => row as never,
        signal: new AbortController().signal,
        committed: async () => {
          order.push("committed");
        },
      },
    };
  };

  it("keeps the candidate state once the revision is committed", async () => {
    const f = fixture();
    expect(await admitDependencyRevisionV1(f.input)).toMatchObject({ kind: "accepted" });
    expect(f.order).toEqual(["commit", "committed"]);
  });

  it("commits a dependency change as a dependency revision and a library swap as a library one", async () => {
    const dependency = fixture();
    await admitDependencyRevisionV1(dependency.input);
    const library = fixture();
    await admitDependencyRevisionV1({ ...library.input, libraryChange: ["helm"] });
    expect([...dependency.origins, ...library.origins]).toEqual(["dependency", "library"]);
  });

  it("refuses a revision whose COMMIT failed, with the history's diagnostics, and keeps nothing", async () => {
    const diagnostic = {
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "system",
      message: "browser storage quota exceeded",
    };
    const f = fixture(undefined, [diagnostic]);
    expect(await admitDependencyRevisionV1(f.input)).toEqual({
      kind: "refused",
      diagnostics: [diagnostic],
    });
    expect(f.order).toEqual(["commit"]);
  });

  it("accepts a revision held after commit with its diagnostics", async () => {
    const diagnostic = {
      code: "KST_TYPE_CHECKER_FAILED",
      fault: "system",
      message: "installed checker settlement held",
    };
    const carried = fixture([diagnostic]);
    expect(await admitDependencyRevisionV1(carried.input)).toEqual({
      kind: "accepted",
      accepted: { acceptedRevisionId: "apr2_b3:1" },
      diagnostics: [diagnostic],
    });
    expect(carried.order).toEqual(["commit", "committed"]);
  });
});

// Review of stage 4: a held start's dependency change enters the gate only while it can still
// answer the hold, holding the repair section across it; after a repair committed it waits for the
// start to end, so nothing moves the head under the start's recovery.
describe("held start dependency exclusive", () => {
  const never = new Promise<never>(() => undefined);

  it("settles a change's wait after a repair committed only once the start ended", async () => {
    let ended!: () => void;
    let standing:
      | { repairing(): boolean; interrupt(): void; readonly ended: Promise<unknown> }
      | undefined = {
      repairing: () => false,
      interrupt: vi.fn(),
      ended: new Promise<void>((resolve) => {
        ended = resolve;
      }),
    };
    let settledAt: string | undefined;
    const waiting = heldStartSettledV1({
      standing: () => standing,
      acceptedRecord: () => "rec:1",
    }).then(() => {
      settledAt = "ended";
    });
    await settled();
    expect(settledAt).toBeUndefined();
    standing = undefined;
    ended();
    await waiting;
    expect(settledAt).toBe("ended");
    // A repair still open is no reason to wait: the change answers the hold.
    standing = { repairing: () => true, interrupt: vi.fn(), ended: never };
    await heldStartSettledV1({ standing: () => standing, acceptedRecord: () => "rec:0" });
  });

  it("interrupts the repair, then holds the repair section across the gate", async () => {
    const order: string[] = [];
    const section = createRepairSectionV1();
    let finish!: () => void;
    const attempt = section(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            order.push("attempt");
            resolve();
          };
        }),
    );
    const standing = {
      repairing: () => true,
      interrupt: () => void order.push("interrupt"),
      ended: never,
    };
    const change = heldStartDependencyExclusiveV1({
      standing: () => standing,
      acceptedRecord: () => "rec:0",
      section,
      exclusive: async () => {
        order.push("gate");
      },
    });
    await settled();
    expect(order).toEqual(["interrupt"]);
    finish();
    await Promise.all([attempt, change]);
    expect(order).toEqual(["interrupt", "attempt", "gate"]);
  });

  it("yields the turn instead of the gate when a repair committed while the change waited for the section", async () => {
    const section = createRepairSectionV1();
    let repaired = false;
    const standing = {
      repairing: () => !repaired,
      interrupt: () => undefined,
      ended: never,
    };
    let finish!: () => void;
    const attempt = section(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const ran: string[] = [];
    const yielded = new Error("yield the turn");
    const change = heldStartDependencyExclusiveV1({
      standing: () => standing,
      acceptedRecord: () => "rec:0",
      section,
      resumed: () => yielded,
      exclusive: async () => {
        ran.push("gate");
      },
    });
    await settled();
    repaired = true;
    finish();
    await attempt;
    // The start recovers the repair: the change runs no gate under it and leaves its turn.
    await expect(change).rejects.toBe(yielded);
    expect(ran).toEqual([]);
  });

  it("passes a change through, unheld, once a start that still stands has ended", async () => {
    const start = { repairing: () => false, interrupt: () => undefined, ended: Promise.resolve() };
    const gate = { standing: () => start, acceptedRecord: () => "rec:1" };
    await heldStartSettledV1(gate);
    const ran: string[] = [];
    await heldStartDependencyExclusiveV1({
      ...gate,
      section: createRepairSectionV1(),
      resumed: () => new Error("yield the turn"),
      exclusive: async () => {
        ran.push("gate");
      },
    });
    expect(ran).toEqual(["gate"]);
  });

  it("runs a change after a repair committed unheld when it cannot yield its turn", async () => {
    const ran: string[] = [];
    await heldStartDependencyExclusiveV1({
      standing: () => ({ repairing: () => false, interrupt: () => undefined, ended: never }),
      acceptedRecord: () => "rec:1",
      section: createRepairSectionV1(),
      exclusive: async () => {
        ran.push("gate");
      },
    });
    expect(ran).toEqual(["gate"]);
  });
});

// Review of stage 4: a held history-sourced repair's assessment and commit each hold the repair
// section, and its commit runs only under the dependency state it was assessed under.
describe("sectioned held repair authoring", () => {
  const harness = () => {
    const committed: unknown[] = [];
    const shaped = {
      assess: async () => ({ kind: "ready", candidate: { id: "candidate" }, work: {} }),
      commit: async (candidate: unknown) => {
        committed.push(candidate);
        return { kind: "stale", stage: "basis", work: {} };
      },
    } as unknown as ProjectAuthoring;
    let state = 0;
    let hold: unknown = projectHistoryStartupUpgradeHeld(
      "installed-dependencies",
      [{ code: "KST_TYPE_ERROR", fault: "user", message: "kept rows" }],
      undefined,
    );
    const section = createRepairSectionV1();
    const authoring = sectionedHeldRepairAuthoringV1({
      shaped,
      section,
      state: () => state,
      hold: () => hold,
    });
    const candidate = async () =>
      (
        (await authoring.assess({} as never, new AbortController().signal)) as unknown as {
          candidate: never;
        }
      ).candidate;
    const commit = (value: never) =>
      authoring.commit(value, undefined, new AbortController().signal, "agent");
    return {
      committed,
      section,
      candidate,
      commit,
      keep: () => {
        state += 1;
      },
      lift: () => {
        hold = undefined;
      },
    };
  };

  it("refuses a commit with the hold's rows after a dependency change kept a new state", async () => {
    const repair = harness();
    const candidate = await repair.candidate();
    repair.keep();
    const committed = await repair.commit(candidate);
    expect(committed).toMatchObject({
      kind: "held",
      diagnostics: [
        { code: "KST_STARTUP_UPGRADE_HELD" },
        { code: "KST_TYPE_ERROR", message: "kept rows" },
      ],
    });
    expect(repair.committed).toEqual([]);
  });

  it("answers stale, as a moved basis does, after a dependency change lifted the hold", async () => {
    const repair = harness();
    const candidate = await repair.candidate();
    repair.keep();
    repair.lift();
    const committed = await repair.commit(candidate);
    expect(committed).toMatchObject({ kind: "stale", stage: "basis" });
    expect(JSON.stringify(committed)).not.toContain("KST_PROJECT_HOST_OPERATION_FAILED");
    expect(repair.committed).toEqual([]);
  });

  it("commits through the ordinary path once another repair lifted the hold", async () => {
    const repair = harness();
    const candidate = await repair.candidate();
    repair.lift();
    await repair.commit(candidate);
    expect(repair.committed).toEqual([candidate]);
  });

  it("holds the repair section across the commit", async () => {
    const repair = harness();
    const candidate = await repair.candidate();
    let release!: () => void;
    const holding = repair.section(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const committing = repair.commit(candidate);
    await settled();
    expect(repair.committed).toEqual([]);
    release();
    await holding;
    await committing;
    expect(repair.committed).toEqual([candidate]);
  });
});
