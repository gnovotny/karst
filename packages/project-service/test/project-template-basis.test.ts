import { describe, expect, it, vi } from "vitest";
import {
  acceptedProjectRevisionIdV2,
  admissionAssessmentV2,
  type ProjectSnapshotV3,
  type ResolvedDerivationContextV1,
} from "@karst/authoring";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { authoredSiteRoster } from "@karst/atlas";
import type { NormProject } from "@karst/nf-transform";
import type { ProjectAuthoringHostV2 } from "../src/project-authoring-host.js";
import {
  NO_SHAPE_RENAMES,
  type ProjectShapeMisfitAssessmentV1,
  type ProjectShapeRenameAssessmentV1,
} from "../src/project-shape-misfits.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
  readProjectDraftNormV1,
} from "../src/project-source-target.js";
import { HELM_PROJECTION_ATTACHMENT_KEY } from "../src/application-projection-port.js";
import { sourceTargetAttachmentIdV1 } from "../src/source-target-authoring.js";
import { FILE_ROUTE_SOURCES, fileRoutePagesOf } from "./file-route-project-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  },
  head: {
    sessionId: "template-basis",
    walEpoch: "template-basis-epoch",
    seq: 1,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  },
  derivationContextId: `dc1_b3:${"d".repeat(32)}`,
};

async function fixture() {
  let current: ProjectSnapshotV3 | null = snapshot;
  const files = [
    { path: "src/app.tsx", source: "export default function App() { return <main />; }" },
  ];
  const project: NormProject = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
  const context = { id: snapshot.derivationContextId } as ResolvedDerivationContextV1;
  const acceptedNormProject = vi.fn<ProjectAuthoringHostV2["acceptedNormProject"]>(async () => ({
    kind: "available",
    snapshot,
    project,
  }));
  const recoverAccepted = vi.fn<ProjectAuthoringHostV2["recovery"]["recoverAccepted"]>(
    async () => ({ outcome: { kind: "recovered" }, work: {} }) as never,
  );
  const host: Pick<
    ProjectAuthoringHostV2,
    "acceptedSnapshot" | "acceptedNormProject" | "recovery"
  > = {
    acceptedSnapshot: () => current,
    acceptedNormProject,
    recovery: {
      recoverAccepted,
      recoverNative: async () => {
        throw new Error("Native recovery must not run");
      },
    },
  };
  const derivationContext = vi.fn(async () => context);
  return {
    project,
    files,
    host,
    context,
    acceptedNormProject,
    recoverAccepted,
    derivationContext,
    read: () => readProjectAcceptedNormV1({ host, derivationContext }, snapshot),
    move: () => {
      current = {
        ...snapshot,
        accepted: { ...snapshot.accepted, acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` },
      };
    },
  };
}

describe("draft NF read", () => {
  const accepted = [
    { path: "src/a.ts", source: "export const a = 1;\n" },
    { path: "src/b.ts", source: "export const b = 1;\n" },
  ];
  const fixture = (contextId = snapshot.derivationContextId) => {
    const project = { files: [] } as unknown as NormProject;
    const draftNormProject = vi.fn<ProjectAuthoringHostV2["draftNormProject"]>(async () => project);
    const read = (draft: typeof accepted) =>
      readProjectDraftNormV1(
        {
          host: { draftNormProject },
          derivationContext: async () => ({ id: contextId }) as ResolvedDerivationContextV1,
          emit: () => {},
        },
        snapshot,
        accepted,
        draft,
      );
    return { project, draftNormProject, read };
  };

  it("sends the draft's exact changes bound to the snapshot", async () => {
    const { project, draftNormProject, read } = fixture();
    const draft = [
      { path: "src/a.ts", source: "export const a = 2;\n" },
      { path: "src/c.ts", source: "export const c = 1;\n" },
    ];
    await expect(read(draft)).resolves.toBe(project);
    const [change] = draftNormProject.mock.calls[0]!;
    expect(change.basis).toEqual(snapshot);
    const { changes } = change as unknown as {
      readonly changes: readonly { readonly operation: string; readonly path: string }[];
    };
    expect(changes.map((row) => [row.operation, row.path])).toEqual([
      ["replace-source-unit", "src/a.ts"],
      ["remove-source-unit", "src/b.ts"],
      ["create-source-unit", "src/c.ts"],
    ]);
  });

  it("leaves a draft whose derivation context cannot resolve to whole normalization", async () => {
    const draftNormProject = vi.fn<ProjectAuthoringHostV2["draftNormProject"]>();
    await expect(
      readProjectDraftNormV1(
        {
          host: { draftNormProject },
          derivationContext: async () => {
            throw new Error("configuration change refused at startup");
          },
          emit: () => {},
        },
        snapshot,
        accepted,
        [accepted[0]!],
      ),
    ).resolves.toBeNull();
    expect(draftNormProject).not.toHaveBeenCalled();
  });

  it("leaves a draft equal to accepted source, or a moved context, to whole normalization", async () => {
    const same = fixture();
    await expect(same.read(accepted)).resolves.toBeNull();
    expect(same.draftNormProject).not.toHaveBeenCalled();
    const moved = fixture("dc1_b3:moved" as typeof snapshot.derivationContextId);
    await expect(moved.read([accepted[0]!])).resolves.toBeNull();
    expect(moved.draftNormProject).not.toHaveBeenCalled();
  });
});

describe("retained project template basis", () => {
  async function coldAdapter(
    h: Awaited<ReturnType<typeof fixture>>,
    rosterAnswers: ProjectAuthoringHostV2["acceptedAuthoredSiteRoster"],
    normalize: () => Promise<never>,
  ) {
    const roster = authoredSiteRoster({
      revision: 1,
      head: snapshot.head,
      rows: deriveAuthenticatedAuthoredSiteRows(h.project),
    });
    const adapter = createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: { ...h.host, acceptedAuthoredSiteRoster: rosterAnswers } as ProjectAuthoringHostV2,
      history: {
        loadAcceptedRevision: async () => ({
          kind: "loaded",
          value: {
            ...snapshot.accepted,
            head: snapshot.head,
            derivationAuthority: { derivationContextId: snapshot.derivationContextId },
            authoredSites: { rosterId: roster.rosterId },
          },
          material: {
            source: {
              files: h.files.map((file) => ({
                path: file.path,
                bytes: new TextEncoder().encode(file.source),
              })),
            },
            assets: { revision: 1, assets: [] },
          },
        }),
        loadAuthoredSiteRoster: async () => ({ kind: "loaded", roster }),
      } as never,
      derivationContext: h.derivationContext,
      deliver: async () => {},
      normalize,
    });
    return { adapter, roster };
  }
  const cold = { kind: "cold-required", reason: "accepted-facts-missing" } as const;

  it("recovers a current cold snapshot through the host, which then serves its roster and file pages", async () => {
    const h = await fixture();
    const filePages = await fileRoutePagesOf(FILE_ROUTE_SOURCES);
    const roster = authoredSiteRoster({
      revision: 1,
      head: snapshot.head,
      rows: deriveAuthenticatedAuthoredSiteRows(h.project),
    });
    const normalize = vi.fn(async () => {
      throw new Error("Current accepted source must recover through its host");
    });
    const answers = vi.fn<ProjectAuthoringHostV2["acceptedAuthoredSiteRoster"]>(async () => cold);
    answers.mockResolvedValueOnce(cold).mockResolvedValueOnce({
      kind: "available",
      snapshot,
      roster,
      sourceComments: [],
      project: h.project,
      filePages,
    });
    const { adapter } = await coldAdapter(h, answers, normalize);
    h.acceptedNormProject.mockResolvedValueOnce(cold);
    const result = await adapter.snapshot();
    expect(result.roster).toEqual(roster);
    expect(result.norm).toBe(h.project);
    expect(result.filePages).toBe(filePages);
    expect(result.files).toEqual(h.files);
    expect(h.recoverAccepted).toHaveBeenCalledTimes(1);
    expect(normalize).not.toHaveBeenCalled();
    await h.read();
    expect(h.recoverAccepted).toHaveBeenCalledTimes(1);
    h.acceptedNormProject.mockResolvedValue(cold);
    await expect(adapter.snapshot()).rejects.toMatchObject({
      code: "KST_SOURCE_TARGET_OPERATION_FAILED",
    });
    expect(normalize).not.toHaveBeenCalled();
  });

  it("refuses a current snapshot whose host still has no authored-site facts after recovery", async () => {
    const h = await fixture();
    const { adapter } = await coldAdapter(
      h,
      async () => cold,
      async () => {
        throw new Error("Current accepted source must not be renormalized");
      },
    );
    h.acceptedNormProject.mockResolvedValueOnce(cold);
    await expect(adapter.snapshot()).rejects.toThrow(TypeError);
    expect(h.recoverAccepted).toHaveBeenCalledTimes(1);
  });

  it("returns the exact retained NF without recovery", async () => {
    const h = await fixture();
    const result = await h.read();
    expect(result.kind).toBe("available");
    if (result.kind === "available") expect(result.project).toBe(h.project);
    expect(h.acceptedNormProject).toHaveBeenCalledExactlyOnceWith(snapshot);
    expect(h.derivationContext).not.toHaveBeenCalled();
    expect(h.recoverAccepted).not.toHaveBeenCalled();
  });

  it("restores and rereads only the exact cold accepted inspection", async () => {
    const h = await fixture();
    h.acceptedNormProject.mockResolvedValueOnce({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    const result = await h.read();
    expect(result.kind).toBe("available");
    if (result.kind === "available") expect(result.project).toBe(h.project);
    expect(h.recoverAccepted).toHaveBeenCalledExactlyOnceWith(
      { snapshot, derivationContext: h.context, reason: "accepted-facts-missing" },
      expect.any(AbortSignal),
    );
    expect(h.acceptedNormProject).toHaveBeenCalledTimes(2);
  });

  it("refuses a stale inspection or one issued for a different snapshot", async () => {
    const h = await fixture();
    h.acceptedNormProject.mockResolvedValueOnce({ kind: "stale" });
    expect(await h.read()).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
    });
    h.acceptedNormProject.mockResolvedValueOnce({
      kind: "available",
      project: h.project,
      snapshot: { ...snapshot, head: { ...snapshot.head, seq: 2 } },
    });
    expect(await h.read()).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
    });
    expect(h.recoverAccepted).not.toHaveBeenCalled();
  });

  it.each(["before read", "during context", "during recovery"] as const)(
    "refuses a basis moved %s",
    async (phase) => {
      const h = await fixture();
      h.acceptedNormProject.mockResolvedValueOnce({
        kind: "cold-required",
        reason: "accepted-facts-missing",
      });
      if (phase === "before read") h.move();
      if (phase === "during context")
        h.derivationContext.mockImplementationOnce(async () => {
          h.move();
          return h.context;
        });
      if (phase === "during recovery")
        h.recoverAccepted.mockImplementationOnce(async () => {
          h.move();
          return { outcome: { kind: "recovered" }, work: {} } as never;
        });
      expect(await h.read()).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
      });
      expect(h.acceptedNormProject).toHaveBeenCalledTimes(phase === "before read" ? 0 : 1);
      expect(h.recoverAccepted).toHaveBeenCalledTimes(phase === "during recovery" ? 1 : 0);
    },
  );

  it("forwards a recovery refusal and never reads an unavailable basis", async () => {
    const h = await fixture();
    h.acceptedNormProject.mockResolvedValueOnce({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    h.recoverAccepted.mockResolvedValueOnce({
      outcome: {
        kind: "held",
        diagnostics: [
          {
            code: "KST_INTERNAL_FAULT",
            fault: "system",
            message: "Recovery unavailable",
            repair: { id: "report-system-fault", params: { reason: "test-recovery" } },
          },
        ],
      },
      work: {},
    } as never);
    expect(await h.read()).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", message: "Recovery unavailable" }],
    });
    expect(h.acceptedNormProject).toHaveBeenCalledTimes(1);
  });

  it("refuses recovery that did not restore its inspection instead of normalizing accepted source", async () => {
    const h = await fixture();
    h.acceptedNormProject.mockResolvedValue({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    expect(await h.read()).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_OPERATION_FAILED",
          message:
            "Project accepted inspection after recovery is cold-required (accepted-facts-missing)",
          repair: { id: "report-system-fault", params: { reason: "accepted-facts-missing" } },
        },
      ],
    });
    expect(h.acceptedNormProject).toHaveBeenCalledTimes(2);
    expect(h.recoverAccepted).toHaveBeenCalledTimes(1);
  });
});

describe("project application projection ports", () => {
  const observed = { basis: { kind: "project" as const, snapshot } } as never;
  const adapterOf = (h: Awaited<ReturnType<typeof fixture>>, templates?: unknown) =>
    createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: h.host as ProjectAuthoringHostV2,
      history: {} as never,
      derivationContext: h.derivationContext,
      deliver: async () => {},
      ...(templates === undefined ? {} : { templates: templates as never }),
    });

  it("reads one accepted catalog session, forwards its refusals, and has no catalog port without templates", async () => {
    const h = await fixture();
    expect(adapterOf(h).applicationCatalog).toBeUndefined();
    const owned = [{ instance: "i:list", path: "src/app.tsx", name: "App", index: 0 }];
    const session = {
      ownedDeclarations: () => ({ kind: "owned", declarations: owned }),
      instances: (query: { kind: string }) =>
        query.kind === "list"
          ? { kind: "listed", instances: [] }
          : { kind: "assemblies", assemblies: [] },
    };
    const refusal = {
      code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID",
      fault: "user",
      message: "markers do not verify",
      repair: { id: "repair-catalog-instance", params: {} },
    };
    const catalog = vi.fn(async (_request: unknown): Promise<unknown> => session);
    const adapter = adapterOf(h, { catalog });
    expect(await adapter.applicationCatalog!(observed)).toEqual({
      kind: "available",
      catalog: { owned, instances: [], assemblies: [] },
    });
    expect(catalog.mock.calls).toEqual([[{ kind: "project", snapshot }]]);
    catalog.mockResolvedValueOnce({ kind: "refused", diagnostics: [refusal] });
    expect(await adapter.applicationCatalog!(observed)).toEqual({
      kind: "refused",
      diagnostics: [refusal],
    });
    catalog.mockResolvedValueOnce({
      ...session,
      ownedDeclarations: () => ({ kind: "refused", diagnostics: [refusal] }),
    });
    expect(await adapter.applicationCatalog!(observed)).toEqual({
      kind: "refused",
      diagnostics: [refusal],
    });
  });
});

describe("refused project template candidates", () => {
  /** Refuse a blueprint create whose candidate `src/Page.tsx` holds `candidate`, with `refused` from the gate. */
  async function refuse(
    candidate: string,
    refused: readonly object[],
    libraryPaths: readonly string[] = [],
    update = false,
    created: Readonly<Record<string, string>> = {},
  ) {
    const h = await fixture();
    const assess = vi.fn(async () => ({
      kind: "refused",
      stage: "gate",
      diagnostics: refused,
      templateFill: {
        change: {
          kind: "source-change",
          version: 1,
          changes: [
            {
              operation: "create-source-unit",
              path: "src/Page.tsx",
              source: new TextEncoder().encode(candidate),
            },
            ...Object.entries(created).map(([path, source]) => ({
              operation: "create-source-unit",
              path,
              source: new TextEncoder().encode(source),
            })),
          ],
        },
        templates: [],
        libraryPaths,
        skippedChecks: { normalization: [], moduleTypeChecks: [] },
      },
    }));
    const adapter = createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: { ...h.host, authoring: { assess } } as never,
      history: {} as never,
      derivationContext: h.derivationContext,
      deliver: async () => {},
      templates: {} as never,
    });
    const observed = {
      basis: { kind: "project", snapshot },
      files: [],
      context: [],
      roster: {},
    } as never;
    const result = update
      ? await adapter.prepareInstanceUpdate!(
          { kind: "assembly-update", id: "a:crud", params: { withRemove: false } },
          observed,
        )
      : await adapter.prepareTemplateFills([{ blueprint: "CRUD", params: {} }], observed, {
          tool: "catalog-instance-create-set",
        });
    if (result.kind !== "refused") throw new Error(JSON.stringify(result));
    return result.diagnostics;
  }
  const at = (line: number, column = 1, file = "src/Page.tsx") => ({
    code: "KST_TYPE_ERROR",
    fault: "user" as const,
    message: `Type mismatch (candidate ${file}:${line}:${column})`,
    repair: {
      id: "resolve-type-error",
      params: { tsCode: 2322, candidateFile: file, candidateLine: line, candidateColumn: column },
    },
  });
  const excerpt = (row: { repair?: { params?: Record<string, unknown> } }) =>
    row.repair?.params?.candidateExcerpt;
  const page = [
    "export function Page() {",
    "  const a = 1;",
    "  const b = 2;",
    "  return (",
    "    <p />",
    "  );",
    "}",
  ];

  it("quote the candidate lines around a located refusal, since the candidate never lands", async () => {
    const long = `  <Form label="Edit" ${"x".repeat(200)} fields={[{ input: "text" }].concat([])} ${"y".repeat(300)} />`;
    const column = long.indexOf("fields=") + 1;
    const located = at(5, column);
    const elsewhere = at(5, column, "src/Other.tsx");
    const lines = [...page.slice(0, 4), long, ...page.slice(5)];
    const from = column - 1 - 120;
    expect(await refuse(lines.join("\n"), [located, elsewhere])).toEqual([
      {
        ...located,
        message: expect.stringContaining(located.message),
        repair: {
          ...located.repair,
          params: {
            ...located.repair.params,
            candidateSource: expect.objectContaining({ path: "src/Page.tsx", continues: false }),
            candidateExcerpt: {
              startLine: 3,
              text: [
                "  const b = 2;",
                "  return (",
                `…${long.slice(from, from + 240)}…`,
                "  );",
                "}",
              ].join("\n"),
            },
          },
        },
      },
      elsewhere,
    ]);
  });

  it("clamp the excerpt at the start and end of the file", async () => {
    const [first, last] = await refuse(page.join("\n"), [at(1), at(7)]);
    expect(excerpt(first!)).toEqual({ startLine: 1, text: page.slice(0, 3).join("\n") });
    expect(excerpt(last!)).toEqual({ startLine: 5, text: page.slice(4).join("\n") });
  });

  it("count lines as candidateLine does: CRLF, CR and the Unicode separators each end one line", async () => {
    const [row] = await refuse("one\r\ntwo\rthree\u2028four\u2029five\nsix", [at(4)]);
    expect(excerpt(row!)).toEqual({ startLine: 2, text: "two\nthree\nfour\nfive\nsix" });
  });

  // #1081: the caller wrote none of a verified library fill's code.
  it("report a type error in a verified library fill's own file as a system fault", async () => {
    const other = {
      code: "KST_UNRESOLVED_IDENTIFIER",
      fault: "user" as const,
      message: "Unresolved",
      repair: {
        id: "declare-element-reference",
        params: { name: "x", candidateFile: "src/Page.tsx", candidateLine: 2, candidateColumn: 1 },
      },
    };
    for (const update of [false, true]) {
      const [generated, elsewhere, unrelated] = await refuse(
        page.join("\n"),
        [at(2), at(2, 1, "src/Other.tsx"), other],
        ["src/Page.tsx"],
        update,
      );
      expect(generated).toMatchObject({
        code: "KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            reason: "generated-template-code",
            tsCode: 2322,
            candidateFile: "src/Page.tsx",
            candidateLine: 2,
            candidateExcerpt: { startLine: 1 },
          },
        },
      });
      // A file the fill did not write holds the caller's code; other codes keep their own contract.
      expect(elsewhere).toEqual(at(2, 1, "src/Other.tsx"));
      expect(unrelated).toMatchObject({
        code: "KST_UNRESOLVED_IDENTIFIER",
        fault: "user",
        repair: { id: "declare-element-reference" },
      });
    }
    // A project template, or a slot only the gate checks, may be the caller's.
    expect((await refuse(page.join("\n"), [at(2)], []))[0]).toMatchObject({
      fault: "user",
      repair: { id: "resolve-type-error" },
    });
  });

  it("excerpt only the first three located diagnostics", async () => {
    const rows = await refuse(page.join("\n"), [
      at(2, 1, "src/Other.tsx"),
      at(1),
      at(2),
      at(3),
      at(4),
    ]);
    expect(rows.map((row) => excerpt(row) === undefined)).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
  });

  const contextFlow = (module = "src/Page.tsx") => ({
    code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
    fault: "user" as const,
    message: "Unsupported callback",
    repair: {
      id: "rewrite-browser-context-flow",
      params: { module, reason: "opaque-callback-boundary" },
    },
  });
  const params = (row: { repair?: { params?: Record<string, unknown> } }) => row.repair?.params;

  // A refused create never lands: the module it names has no path source_read can open.
  it("give a refusal naming a created module its text, and say it is generated and unsaved", async () => {
    const text = page.join("\n");
    for (const update of [false, true]) {
      const [first, again, elsewhere] = await refuse(
        text,
        [contextFlow(), contextFlow(), contextFlow("src/Other.tsx")],
        [],
        update,
      );
      expect(first).toMatchObject({
        code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
        fault: "user",
        repair: {
          id: "rewrite-browser-context-flow",
          params: {
            module: "src/Page.tsx",
            reason: "opaque-callback-boundary",
            candidateSource: {
              path: "src/Page.tsx",
              text,
              utf8Bytes: new TextEncoder().encode(text).byteLength,
              continues: false,
            },
          },
        },
      });
      expect(first!.message).toMatch(/^Unsupported callback/u);
      expect(first!.message).toContain("src/Page.tsx is generated code");
      expect(first!.message).toContain("never saved, so source_read cannot show it");
      expect(first!.message).toContain("repair.params.candidateSource holds its text");
      // The text travels once; a later row points back at it.
      expect(params(again!)?.candidateSource).toBeUndefined();
      expect(again!.message).toContain("An earlier diagnostic's candidateSource holds its text");
      // A module the fill did not create is read as before.
      expect(elsewhere).toEqual(contextFlow("src/Other.tsx"));
    }
  });

  it("bound the generated text at a whole line, and state the cut", async () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `export const n${index} = ${index};`);
    const text = lines.join("\n");
    const utf8Bytes = new TextEncoder().encode(text).byteLength;
    expect(utf8Bytes).toBeGreaterThan(24 * 1024);
    const [row] = await refuse(text, [contextFlow()]);
    const shown = params(row!)?.candidateSource as {
      text: string;
      shownBytes: number;
      utf8Bytes: number;
      continues: boolean;
    };
    expect(shown.continues).toBe(true);
    expect(shown.utf8Bytes).toBe(utf8Bytes);
    expect(shown.shownBytes).toBeLessThanOrEqual(24 * 1024);
    expect(lines.slice(0, shown.text.split("\n").length - 1).join("\n") + "\n").toBe(shown.text);
    expect(row!.message).toContain(`holds its first ${shown.shownBytes} of ${utf8Bytes} bytes`);
  });

  it("spend one bound across the modules of a refusal, and say when a module did not fit", async () => {
    const filler = `// ${"x".repeat(100)}\n`.repeat(300);
    const [first, second] = await refuse(
      filler,
      [contextFlow(), contextFlow("src/Second.tsx")],
      [],
      false,
      { "src/Second.tsx": filler },
    );
    expect(params(first!)?.candidateSource).toMatchObject({ continues: true });
    expect(params(second!)?.candidateSource).toBeUndefined();
    expect(second!.message).toContain("src/Second.tsx is generated code");
    expect(second!.message).toContain("Its text did not fit this result");
  });
});

describe("catalog creates of a stub", () => {
  it("refuse as a request shape before any placement or assessment, on a routed create and a create set", async () => {
    const h = await fixture();
    const assess = vi.fn();
    const starter = { module: "stubs/starter.tsx", export: "Starter", version: "", table: {} };
    const adapter = createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: { ...h.host, authoring: { assess } } as never,
      history: {} as never,
      derivationContext: h.derivationContext,
      deliver: async () => {},
      templates: {
        libraryTemplates: () => ({ templates: new Map([["Starter", starter]]), diagnostics: [] }),
      } as never,
    });
    const fill = {
      template: { library: "Starter" },
      fills: {},
      placement: { kind: "new-module", path: "src/Starter.tsx" },
    } as never;
    for (const tool of ["application_write", "catalog-instance-create-set"] as const) {
      const result = await adapter.prepareTemplateFills(
        [fill],
        { basis: { kind: "project", snapshot } } as never,
        { tool },
      );
      expect(result).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            fault: "user",
            repair: {
              id: "fix-source-request",
              params: { component: tool, reason: "request-shape" },
            },
          },
        ],
      });
      expect(result.kind === "refused" && result.diagnostics[0]!.message).toMatch(
        /^Starter is a stub: .*instance\.create entry of application_write/u,
      );
    }
    expect(assess).not.toHaveBeenCalled();
  });
});

describe("project element edits (nf-edit)", () => {
  const handle = {
    kind: "node" as const,
    path: "src/app.tsx",
    id: `b3:${"1".repeat(32)}`,
    occurrence: [0, 2, 0, 0],
  };
  const nfEdit = {
    operations: [
      {
        kind: "jsx.property.set" as const,
        target: handle,
        name: "class",
        valueExpression: '"p-4"',
      },
    ],
    scope: "all" as const,
  };
  // The edit as a batch: the project adapter prepares it through the gate's project-operations arm.
  const entries = [
    { kind: "nf-edit" as const, nfEdit },
    {
      kind: "instance.update" as const,
      id: "i:fixture",
      changes: {
        fills: {
          title: { kind: "literal" as const, value: "Tasks" },
          body: { kind: "literal" as const, value: "x" },
        },
      },
    },
    {
      kind: "assembly.update" as const,
      id: "a:crud",
      changes: { params: { withRemove: false }, partFills: { main: { fills: {} } } },
    },
  ];
  const facts = {
    modules: {},
    members: {},
    sites: [],
    records: [],
    assemblies: {},
    declarations: {},
    membership: {},
    edges: [],
    dynamic: [],
  };
  const batch = { entries, facts };
  /** A valid assessment of a successor of `snapshot`: allowed, or asking for confirmation. */
  function assessment(outcome: "allow" | "confirmation-required", prepared = "3") {
    const head = { ...snapshot.head, seq: snapshot.head.seq + 1 };
    const sourceManifestId = `sm1_b3:${"1".repeat(32)}` as const;
    const projectAssetManifestId = `pam1_b3:${"2".repeat(32)}` as const;
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: head.projectId,
    });
    const made = admissionAssessmentV2({
      revision: 2,
      outcome,
      preparedId: `prep3_b3:${prepared.repeat(32)}`,
      occurrence: {
        revision: 2,
        kind: "successor",
        requestId: `paor2_b3:${"4".repeat(32)}`,
        head,
        acceptedRevisionId,
        sourceManifestId,
        projectAssetManifestId,
        normalizedProjectRevisionId: head.projectId,
        headProjectId: head.projectId,
        from: { head: snapshot.head, acceptedRevisionId: snapshot.accepted.acceptedRevisionId },
      },
      policy: {
        revision: 1,
        gateRuleEpoch: "gate/element-edit-test",
        policyContextId: `b3:${"6".repeat(32)}`,
      },
      diagnostics: [],
      ...(outcome === "allow" ? {} : { reasons: ["removes-authored-objects"] }),
    } as never);
    if (made.outcome === "refuse") throw new Error("expected an assessment that can be saved");
    return made;
  }
  /** The project adapter over a gate that answers `assessed`, with the edited source the fill service would return. */
  async function edits(
    assessed: (request: { readonly fill?: unknown }) => unknown,
    misfits?: ProjectShapeMisfitAssessmentV1,
    renames?: ProjectShapeRenameAssessmentV1,
    /** The digests of the rows each `keep-one` misfit keeps, read with the misfits. */
    selections?: () => Readonly<Record<string, string>>,
  ) {
    const h = await fixture();
    const before = new TextEncoder().encode(h.files[0]!.source);
    const templateFill = {
      change: {
        kind: "source-change",
        version: 1,
        changes: [
          {
            operation: "replace-source-unit",
            path: "src/app.tsx",
            expectedContentHash: sourceContentHashSync(before),
            source: new TextEncoder().encode(
              'export default function App() { return <main class="p-4" />; }',
            ),
          },
        ],
      },
      modules: [{ path: "src/app.tsx", change: "spliced" as const }],
      templates: [],
      libraryPaths: [],
      entries: [{ changed: true }],
      skippedChecks: { normalization: [], moduleTypeChecks: [] },
    };
    const assess = vi.fn(
      async (request: {
        readonly kind: string;
        readonly fill?: unknown;
        readonly metadata?: unknown;
      }) => assessed(request) as never,
    );
    const held = {
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      message: "commit reached",
      repair: { id: "report-system-fault", params: { reason: "test-commit" } },
    };
    // `land()`: commits are accepted, and history then finds the saved revision.
    const landing = { on: false };
    const accepted = {
      ...snapshot.accepted,
      head: snapshot.head,
      derivationAuthority: { derivationContextId: snapshot.derivationContextId },
    };
    const commit = vi.fn(
      async (
        _candidate: unknown,
        _consent: unknown,
        _signal?: unknown,
        _origin?: unknown,
        _metadata?: unknown,
      ) => (landing.on ? { kind: "accepted", accepted } : { kind: "held", diagnostics: [held] }),
    );
    // What the host names each confirmation reason's subjects as, for the candidate it is given.
    const admissionReasonSubjects = vi.fn((_candidate: unknown) => [
      {
        reason: "removes-authored-objects",
        key: '[2,"src/app.tsx","module","Badge"]',
        label: { kind: "declaration", path: "src/app.tsx", name: "Badge" },
      },
    ]);
    // The candidate declares no collection here; `misfits` answers what the database holds.
    const adapter = createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: {
        ...h.host,
        authoring: { assess, commit },
        preparedPreviewMaterial: () => ({ facts: { derived: { files: [] } } }),
        admissionReasonSubjects,
      } as never,
      history: {
        lookupAcceptedAssessment: async () =>
          landing.on && commit.mock.calls.length > 0
            ? { kind: "accepted", value: snapshot.accepted }
            : { kind: "not-accepted" },
        loadAcceptedRevision: async () => ({ kind: "loaded", value: accepted }),
        readInitialRevisionAnnotation: async () => ({
          title: null,
          titleSource: "generated",
          milestoneId: null,
        }),
      } as never,
      derivationContext: h.derivationContext,
      deliver: async () => {},
      templates: {} as never,
      // One read, as the runtime's: renames settle first, and misfits are counted under them.
      ...(misfits === undefined && renames === undefined
        ? {}
        : {
            shapeTransition: async (target, { choices: _choices, ...input }, signal) => {
              const renaming =
                renames === undefined ? NO_SHAPE_RENAMES : await renames(target, input, signal);
              return {
                renaming,
                misfits:
                  misfits === undefined || renaming.questions.length > 0
                    ? []
                    : await misfits(
                        target,
                        signal,
                        ...(renaming.renames.length === 0 ? [] : ([renaming.renames] as const)),
                      ),
                ...(selections === undefined ? {} : { selections: selections() }),
              };
            },
          }),
    });
    const observed = {
      basis: { kind: "project", snapshot },
      files: [],
      context: [],
      roster: {},
    } as never;
    const candidate = (made: ReturnType<typeof assessment>) => ({
      kind: made.outcome === "allow" ? "ready" : "confirmation-required",
      candidate: {
        revisionMetadata: { title: null, milestoneId: null },
        gate: { assessment: made },
      },
      templateFill,
    });
    return {
      adapter,
      assess,
      commit,
      admissionReasonSubjects,
      observed,
      templateFill,
      candidate,
      held,
      move: h.move,
      land: () => {
        landing.on = true;
      },
    };
  }

  it("quotes the candidate around a located refusal", async () => {
    const located = {
      code: "KST_TYPE_ERROR",
      fault: "user",
      message: "Type mismatch (candidate src/app.tsx:1:1)",
      repair: {
        id: "resolve-type-error",
        params: {
          tsCode: 2322,
          candidateFile: "src/app.tsx",
          candidateLine: 1,
          candidateColumn: 1,
        },
      },
    };
    const gated = await edits(() => ({
      kind: "refused",
      stage: "gate",
      diagnostics: [located],
      templateFill: gated.templateFill,
    }));
    expect(await gated.adapter.prepareBatch!(batch, gated.observed)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TYPE_ERROR",
          repair: {
            params: {
              candidateExcerpt: {
                startLine: 1,
                text: 'export default function App() { return <main class="p-4" />; }',
              },
            },
          },
        },
      ],
    });
  });

  it("leaves a refusal naming a replaced module, and a refactor's new module, as the gate wrote it", async () => {
    const refusal = (module: string) => ({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      fault: "user",
      message: "Unsupported callback",
      repair: {
        id: "rewrite-browser-context-flow",
        params: { module, reason: "opaque-callback-boundary" },
      },
    });
    // A replaced module stays readable at its accepted text.
    const replaced = await edits(() => ({
      kind: "refused",
      stage: "gate",
      diagnostics: [refusal("src/app.tsx")],
      templateFill: replaced.templateFill,
    }));
    expect(await replaced.adapter.prepareBatch!(batch, replaced.observed)).toMatchObject({
      kind: "refused",
      diagnostics: [refusal("src/app.tsx")],
    });
    // component.extract moves the caller's own code, so nothing about it is generated.
    const extract = await edits(() => ({
      kind: "refused",
      stage: "gate",
      diagnostics: [refusal("src/card.tsx")],
      templateFill: {
        ...extract.templateFill,
        change: {
          kind: "source-change",
          version: 1,
          changes: [
            {
              operation: "create-source-unit",
              path: "src/card.tsx",
              source: new TextEncoder().encode("export function Card() { return <i />; }"),
            },
          ],
        },
      },
    }));
    const refused = await extract.adapter.prepareBatch!(
      {
        entries: [
          {
            kind: "nf-refactor",
            refactor: {
              kind: "component.extract",
              target: { kind: "node", path: "src/app.tsx", id: "n", occurrence: [0] },
              name: "Card",
              destination: { kind: "new-module", path: "src/card.tsx" },
            },
          },
        ],
      } as never,
      extract.observed,
    );
    expect(refused).toEqual({ kind: "refused", diagnostics: [refusal("src/card.tsx")] });
  });

  it("refuses a batch whose accepted basis moved before the gate assesses it as stale", async () => {
    const h = await edits(() => h.candidate(assessment("allow")));
    h.move();
    expect(await h.adapter.prepareBatch!(batch, h.observed)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_STALE",
          fault: "user",
          repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
        },
      ],
    });
    expect(h.assess).not.toHaveBeenCalled();
  });

  describe("misfit rows confirmed before a save", () => {
    const archived = {
      id: "enum/todo/status/archived",
      kind: "enum" as const,
      entity: "todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [
        { action: "map-value" as const, to: "open", rows: 3 },
        { action: "map-value" as const, to: "done", rows: 3 },
      ],
      blockedBy: [{ entity: "comment", field: "todo", rows: 1 }],
    };
    /** A prepared batch whose save finds `rows` in the database; the policy says `outcome`. */
    async function misfitting(
      rows: () => Promise<readonly unknown[]>,
      outcome: "allow" | "confirmation-required" = "allow",
      selections?: () => Readonly<Record<string, string>>,
    ) {
      const made = assessment(outcome);
      const shapeMisfits = vi.fn(
        async (_target: unknown, _signal: AbortSignal) => (await rows()) as never,
      );
      const h = await edits(() => h.candidate(made), shapeMisfits, undefined, selections);
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return { ...h, plan: prepared.plan, assessmentId: made.assessmentId, shapeMisfits };
    }
    const person = (h: Awaited<ReturnType<typeof misfitting>>, choices: Record<string, unknown>) =>
      // A stored plan: choices survive the coordinator's JSON round trip and plan decoding.
      JSON.parse(
        JSON.stringify(
          h.adapter.confirmationPlan!(
            h.plan,
            "source-target-confirmation-v1:person",
            choices as never,
          ),
        ),
      );

    it("asks with the misfits although the policy allows, and commits nothing", async () => {
      const h = await misfitting(async () => [archived]);
      expect(h.adapter.confirmationForPlan!(h.plan)).toBeNull();
      expect(await h.adapter.save(h.plan)).toEqual({
        kind: "confirmation-required",
        confirmation: {
          operationId: expect.stringMatching(/^ati1_b3:/u),
          assessmentId: h.assessmentId,
          reasons: [],
          misfits: [archived],
        },
      });
      // The target is the candidate's own declarations.
      expect(h.shapeMisfits).toHaveBeenCalledWith([], expect.any(AbortSignal));
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("saves without asking when no rows misfit", async () => {
      const h = await misfitting(async () => []);
      expect(await h.adapter.save(h.plan)).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        undefined,
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("commits the person's choices as row rules", async () => {
      const h = await misfitting(async () => [archived]);
      expect(
        await h.adapter.save(person(h, { [archived.id]: { action: "map-value", to: "done" } })),
      ).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          assessmentId: h.assessmentId,
          confirmationId: expect.stringMatching(/^source-target-confirmation-v1:/u),
          rowRules: [{ misfit: archived.id, action: "map-value", to: "done" }],
        },
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("refuses an agent's relayed consent when misfits are listed, beside the policy reasons", async () => {
      const h = await misfitting(async () => [archived], "confirmation-required");
      const relayed = h.adapter.confirmationPlan!(
        h.plan,
        "source-target-agent-confirmation-v1:agent",
      );
      expect(await h.adapter.save(relayed)).toMatchObject({
        kind: "confirmation-required",
        confirmation: { reasons: ["removes-authored-objects"], misfits: [archived] },
        diagnostics: [
          {
            code: "KST_CONFIRMATION_STALE",
            repair: { id: "reconfirm-pending-change", params: { reason: "person-only" } },
          },
        ],
      });
      // An agent cannot consent to an assessment the policy allows at all.
      const allowed = await misfitting(async () => [archived]);
      expect(() =>
        allowed.adapter.confirmationPlan!(
          allowed.plan,
          "source-target-agent-confirmation-v1:agent",
        ),
      ).toThrow(TypeError);
      expect(h.commit).not.toHaveBeenCalled();
      // The person answers both: the reasons with the confirmation, the misfits with choices.
      expect(
        await h.adapter.save(person(h, { [archived.id]: { action: "map-value", to: "open" } })),
      ).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          assessmentId: h.assessmentId,
          rowRules: [{ misfit: archived.id, action: "map-value", to: "open" }],
        }),
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("lists the misfits to a person who chose nothing, and asks again, marked, when they changed", async () => {
      const h = await misfitting(async () => [archived]);
      expect(await h.adapter.save(person(h, {}))).toEqual({
        kind: "confirmation-required",
        confirmation: expect.objectContaining({ misfits: [archived] }),
      });
      expect(
        await h.adapter.save(
          person(h, { "enum/todo/status/stale": { action: "map-value", to: "done" } }),
        ),
      ).toMatchObject({
        kind: "confirmation-required",
        confirmation: { misfits: [archived] },
        diagnostics: [
          { code: "KST_CONFIRMATION_STALE", repair: { params: { reason: "misfits-changed" } } },
        ],
      });
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("asks again with KST_SHAPE_ROW_RULE_INVALID for a choice the assessment does not offer", async () => {
      const h = await misfitting(async () => [archived]);
      expect(
        await h.adapter.save(person(h, { [archived.id]: { action: "delete-rows" } })),
      ).toMatchObject({
        kind: "confirmation-required",
        confirmation: { misfits: [archived] },
        diagnostics: [
          {
            code: "KST_SHAPE_ROW_RULE_INVALID",
            repair: { params: { reason: "delete-blocked", misfit: archived.id } },
          },
        ],
      });
      expect(h.commit).not.toHaveBeenCalled();
    });

    describe("carried from the call's preview", () => {
      const level = {
        id: "not-null/todo/level",
        kind: "not-null" as const,
        entity: "todo",
        field: "level",
        rows: 2,
        options: [
          { action: "set-value" as const, value: "high", rows: 2 },
          { action: "delete-rows" as const, rows: 2 },
        ],
      };
      const code = {
        id: "unique/todo/code",
        kind: "unique" as const,
        entity: "todo",
        field: "code",
        rows: 3,
        options: [{ action: "keep-one" as const, keep: "lowest-id" as const, rows: 1 }],
      };
      const KEPT = `kr1_${"a".repeat(64)}`;
      /** The person's answers during the preview, as the save carries them in its plan. */
      const carried = (
        h: Awaited<ReturnType<typeof misfitting>>,
        choices?: Record<string, unknown>,
        selections?: Record<string, string>,
      ) =>
        JSON.parse(
          JSON.stringify(
            h.adapter.confirmationPlan!(
              h.plan,
              "source-target-preview-confirmation-v1:call",
              choices as never,
              undefined,
              { carried: true, ...(selections === undefined ? {} : { selections }) },
            ),
          ),
        );
      const rules = (h: Awaited<ReturnType<typeof misfitting>>) =>
        (h.commit.mock.calls[0]![1] as { rowRules?: unknown } | undefined)?.rowRules;

      it("a carried set-value commits once with its rule, asking nothing again", async () => {
        const h = await misfitting(async () => [level]);
        expect(
          await h.adapter.save(carried(h, { [level.id]: { action: "set-value", value: "high" } })),
        ).toEqual({ kind: "refused", diagnostics: [h.held] });
        expect(h.shapeMisfits).toHaveBeenCalledOnce();
        expect(h.commit).toHaveBeenCalledOnce();
        expect(rules(h)).toEqual([{ misfit: level.id, action: "set-value", value: "high" }]);
      });

      it("a save that lands is saved with the carried choice's rule", async () => {
        const h = await misfitting(async () => [level]);
        h.land();
        expect(
          await h.adapter.save(carried(h, { [level.id]: { action: "set-value", value: "high" } })),
        ).toEqual({ kind: "saved", basis: expect.anything() });
        expect(rules(h)).toEqual([{ misfit: level.id, action: "set-value", value: "high" }]);
      });

      it("a carried set-value whose value the assessment no longer offers asks again with KST_SHAPE_ROW_RULE_INVALID, prefilled", async () => {
        const h = await misfitting(async () => [level]);
        const choice = { action: "set-value", value: "low" };
        expect(await h.adapter.save(carried(h, { [level.id]: choice }))).toEqual({
          kind: "confirmation-required",
          confirmation: {
            operationId: expect.stringMatching(/^ati1_b3:/u),
            assessmentId: h.assessmentId,
            reasons: [],
            misfits: [level],
            prefilledChoices: { [level.id]: choice },
          },
          diagnostics: [
            expect.objectContaining({
              code: "KST_SHAPE_ROW_RULE_INVALID",
              repair: expect.objectContaining({
                params: expect.objectContaining({ reason: "invalid-option", misfit: level.id }),
              }),
            }),
          ],
        });
        expect(h.commit).not.toHaveBeenCalled();
      });

      it("drops a carried choice for a misfit no longer listed, and commits", async () => {
        const stale = { "enum/todo/status/stale": { action: "map-value", to: "done" } };
        const h = await misfitting(async () => [archived]);
        await h.adapter.save(
          carried(h, { ...stale, [archived.id]: { action: "map-value", to: "done" } }),
        );
        expect(rules(h)).toEqual([{ misfit: archived.id, action: "map-value", to: "done" }]);
        // No misfit listed at all: the save commits as with no answers.
        const none = await misfitting(async () => []);
        expect(await none.adapter.save(carried(none, stale))).toEqual({
          kind: "refused",
          diagnostics: [none.held],
        });
        expect(none.commit).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          undefined,
          expect.any(AbortSignal),
          "agent",
          undefined,
          undefined,
          { prospective: expect.any(Function) },
        );
      });

      it("applies a carried delete-rows although its question now matches more rows than when answered", async () => {
        // Answered when the misfit counted 2 rows; the save counts 5 (the same null rows selected).
        const h = await misfitting(
          async () => [
            { ...level, rows: 5, options: level.options.map((option) => ({ ...option, rows: 5 })) },
          ],
          "allow",
          () => ({ [level.id]: "where:null" }),
        );
        expect(
          await h.adapter.save(
            carried(h, { [level.id]: { action: "delete-rows" } }, { [level.id]: "where:null" }),
          ),
        ).toEqual({ kind: "refused", diagnostics: [h.held] });
        expect(h.commit).toHaveBeenCalledOnce();
        expect(rules(h)).toEqual([{ misfit: level.id, action: "delete-rows" }]);
      });

      it("asks again, prefilled, when a carried delete-rows would select other rows than answered", async () => {
        // Answered while `level` existed (its delete took the null rows) under a rename from
        // `legacy`; the final write keeps `legacy`, so `level` is new and its delete takes every
        // row under the same misfit id.
        const where = { current: "where:all" };
        const h = await misfitting(
          async () => [level],
          "allow",
          () => ({
            [level.id]: where.current,
          }),
        );
        const deleting = { [level.id]: { action: "delete-rows" } };
        const plan = JSON.parse(
          JSON.stringify(
            h.adapter.confirmationPlan!(
              h.plan,
              "source-target-preview-confirmation-v1:call",
              deleting as never,
              { "rename/field/todo/legacy": { action: "rename", to: "level" } },
              { carried: true, selections: { [level.id]: "where:null" } },
            ),
          ),
        );
        expect(await h.adapter.save(plan)).toEqual({
          kind: "confirmation-required",
          confirmation: expect.objectContaining({ misfits: [level], prefilledChoices: deleting }),
        });
        // An answer that stored no selection asks again too.
        expect(await h.adapter.save(carried(h, deleting))).toMatchObject({
          kind: "confirmation-required",
          confirmation: { prefilledChoices: deleting },
        });
        expect(h.commit).not.toHaveBeenCalled();
        where.current = "where:null";
        await h.adapter.save(plan);
        expect(rules(h)).toEqual([{ misfit: level.id, action: "delete-rows" }]);
      });

      it("applies a carried keep-one only while each group keeps the row kept at the answer, else asks again, prefilled", async () => {
        const kept = { current: KEPT };
        const h = await misfitting(
          async () => [code],
          "allow",
          () => ({
            [code.id]: kept.current,
          }),
        );
        const keepOne = { [code.id]: { action: "keep-one" } };
        // A row with a lower id joined a group: the save would keep another row than the person saw.
        kept.current = `kr1_${"b".repeat(64)}`;
        expect(await h.adapter.save(carried(h, keepOne, { [code.id]: KEPT }))).toEqual({
          kind: "confirmation-required",
          confirmation: expect.objectContaining({ misfits: [code], prefilledChoices: keepOne }),
        });
        expect(h.commit).not.toHaveBeenCalled();
        kept.current = KEPT;
        await h.adapter.save(carried(h, keepOne, { [code.id]: KEPT }));
        expect(rules(h)).toEqual([{ misfit: code.id, action: "keep-one" }]);
      });

      it("asks again, prefilled, for a carried keep-one when the save's read lists no digest", async () => {
        const h = await misfitting(async () => [code]);
        const keepOne = { [code.id]: { action: "keep-one" } };
        expect(await h.adapter.save(carried(h, keepOne, { [code.id]: KEPT }))).toEqual({
          kind: "confirmation-required",
          confirmation: expect.objectContaining({ misfits: [code], prefilledChoices: keepOne }),
        });
        expect(h.commit).not.toHaveBeenCalled();
      });

      it("a carried consent beside unanswered misfits asks again without KST_CONFIRMATION_STALE", async () => {
        const h = await misfitting(async () => [archived, level], "confirmation-required");
        const asked = await h.adapter.save(
          carried(h, { [level.id]: { action: "set-value", value: "high" } }),
        );
        expect(asked).toEqual({
          kind: "confirmation-required",
          confirmation: {
            operationId: expect.stringMatching(/^ati1_b3:/u),
            assessmentId: h.assessmentId,
            reasons: ["removes-authored-objects"],
            misfits: [archived, level],
            prefilledChoices: { [level.id]: { action: "set-value", value: "high" } },
          },
        });
        expect(await h.adapter.save(carried(h))).not.toHaveProperty("diagnostics");
        expect(h.commit).not.toHaveBeenCalled();
      });
    });

    it("refuses coded when the database cannot be read or the misfits do not fit one confirmation", async () => {
      const unavailable = Object.assign(new Error("the project database is starting"), {
        code: "KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE",
        fault: "system",
        repair: { id: "retry-after", params: { reason: "database-unavailable" } },
      });
      const h = await misfitting(async () => {
        throw unavailable;
      });
      expect(await h.adapter.save(h.plan)).toEqual({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE",
            fault: "system",
            message: "the project database is starting",
            repair: { id: "retry-after", params: { reason: "database-unavailable" } },
          },
        ],
      });
      const many = Array.from({ length: 257 }, (_, index) => ({
        ...archived,
        id: `enum/todo/status/v${String(index).padStart(3, "0")}`,
        value: `v${index}`,
      }));
      const large = await misfitting(async () => many);
      expect(await large.adapter.save(large.plan)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SHAPE_ROW_RULE_INVALID",
            repair: { params: { reason: "confirmation-too-large" } },
          },
        ],
      });
      // Under 256 misfits, more bytes than the replies carry also refuse.
      const wide = await misfitting(async () =>
        Array.from({ length: 120 }, (_, index) => ({
          ...archived,
          id: `enum/todo/status/w${String(index).padStart(3, "0")}`,
          value: `w${index}-${"x".repeat(200)}`,
        })),
      );
      expect(await wide.adapter.save(wide.plan)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SHAPE_ROW_RULE_INVALID",
            message: expect.stringMatching(/more than 24576/u),
            repair: { params: { reason: "confirmation-too-large" } },
          },
        ],
      });
      expect(h.commit).not.toHaveBeenCalled();
      expect(large.commit).not.toHaveBeenCalled();
      expect(wide.commit).not.toHaveBeenCalled();
    });
  });

  describe("rename questions settled before misfits", () => {
    const question = {
      id: "rename/field/Todo/title",
      kind: "field" as const,
      entity: "Todo",
      from: "title",
      options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
    };
    const renamed = { kind: "field" as const, entity: "Todo", from: "title", to: "name" };
    const archived = {
      id: "enum/Todo/status/archived",
      kind: "enum" as const,
      entity: "Todo",
      field: "status",
      value: "archived",
      rows: 1,
      options: [{ action: "map-value" as const, to: "open", rows: 1 }],
    };
    const answers = { [question.id]: { action: "rename" as const, to: "name" } };
    /**
     * A prepared batch whose transition removes `title` and adds `name`: the stand-in rename
     * assessment settles the question from declarations or answers, as `resolveShapeRenames` does.
     */
    async function renaming(misfits: readonly unknown[] = [], refuse?: Error) {
      const made = assessment("allow");
      const shapeRenames = vi.fn(
        async (
          _target: unknown,
          input: { declared?: readonly unknown[]; answers?: Record<string, { action: string }> },
        ) => {
          if (refuse !== undefined) throw refuse;
          if (input.declared !== undefined)
            return { renames: input.declared, questions: [], answered: {} } as never;
          const answer = input.answers?.[question.id];
          if (answer === undefined)
            return { renames: [], questions: [question], answered: {} } as never;
          return {
            renames: answer.action === "rename" ? [renamed] : [],
            questions: [],
            answered: { [question.id]: answer },
          } as never;
        },
      );
      const shapeMisfits = vi.fn(async () => misfits as never);
      const h = await edits(() => h.candidate(made), shapeMisfits, shapeRenames);
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      return {
        ...h,
        plan: prepared.plan,
        assessmentId: made.assessmentId,
        shapeRenames,
        shapeMisfits,
      };
    }
    const confirmed = (
      h: Awaited<ReturnType<typeof renaming>>,
      choices: Record<string, unknown>,
      given?: Record<string, unknown>,
    ) =>
      JSON.parse(
        JSON.stringify(
          h.adapter.confirmationPlan!(
            h.plan,
            "source-target-confirmation-v1:person",
            choices as never,
            given as never,
          ),
        ),
      );

    it("asks the rename questions alone, before any misfit, and commits nothing", async () => {
      const h = await renaming([archived]);
      expect(await h.adapter.save(h.plan)).toEqual({
        kind: "confirmation-required",
        confirmation: {
          operationId: expect.stringMatching(/^ati1_b3:/u),
          assessmentId: h.assessmentId,
          reasons: [],
          renameQuestions: [question],
        },
      });
      expect(h.shapeMisfits).not.toHaveBeenCalled();
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("stores the agent's declared renames in the record without asking, the last declared only", async () => {
      const h = await renaming();
      // A second declaration replaces the first; an empty one clears it.
      const first = h.adapter.declareRenames!(h.plan, [{ ...renamed, to: "label" }]);
      expect(h.adapter.declareRenames!(first, [])).toEqual(h.plan);
      const declared = JSON.parse(JSON.stringify(h.adapter.declareRenames!(first, [renamed])));
      expect(await h.adapter.save(declared)).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.shapeRenames).toHaveBeenCalledWith(
        [],
        { declared: [renamed] },
        expect.any(AbortSignal),
      );
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          assessmentId: h.assessmentId,
          confirmationId: expect.stringMatching(/^source-target-confirmation-v1:/u),
          renames: [renamed],
        },
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("refuses declared renames that do not fit, coded", async () => {
      const misfit = Object.assign(
        new Error("KST_SHAPE_RENAMES_INVALID: field rename Todo.title to name: type-mismatch"),
        {
          code: "KST_SHAPE_RENAMES_INVALID",
          fault: "user",
          repair: { id: "fix-shape-rename-declaration", params: { reason: "type-mismatch" } },
        },
      );
      const h = await renaming([], misfit);
      expect(await h.adapter.save(h.adapter.declareRenames!(h.plan, [renamed]))).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_SHAPE_RENAMES_INVALID", repair: { params: { reason: "type-mismatch" } } },
        ],
      });
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("takes the person's answers, lists misfits under them with the answers, then commits rules and renames", async () => {
      const h = await renaming([archived]);
      expect(await h.adapter.save(confirmed(h, {}, answers))).toEqual({
        kind: "confirmation-required",
        confirmation: {
          operationId: expect.stringMatching(/^ati1_b3:/u),
          assessmentId: h.assessmentId,
          reasons: [],
          misfits: [archived],
          renames: answers,
        },
      });
      expect(h.shapeMisfits).toHaveBeenCalledWith([], expect.any(AbortSignal), [renamed]);
      expect(
        await h.adapter.save(
          confirmed(h, { [archived.id]: { action: "map-value", to: "open" } }, answers),
        ),
      ).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          assessmentId: h.assessmentId,
          confirmationId: expect.stringMatching(/^source-target-confirmation-v1:/u),
          rowRules: [{ misfit: archived.id, action: "map-value", to: "open" }],
          renames: [renamed],
        },
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("saves an unrelated answer with no renames", async () => {
      const h = await renaming();
      expect(
        await h.adapter.save(confirmed(h, {}, { [question.id]: { action: "unrelated" } })),
      ).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        undefined,
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });

    it("keeps a carried rename answer when another is no longer offered", async () => {
      const second = {
        id: "rename/field/Todo/notes",
        kind: "field" as const,
        entity: "Todo",
        from: "notes",
        options: [{ action: "rename" as const, to: "body" }, { action: "unrelated" as const }],
      };
      const taken: unknown[] = [];
      // As `resolveShapeRenames`: an answer a question does not offer refuses KST_RENAME_ANSWERS_INVALID.
      const shapeRenames = vi.fn(
        async (
          _target: unknown,
          input: { answers?: Record<string, { action: string; to?: string }> },
        ) => {
          taken.push(input.answers);
          const answered: Record<string, unknown> = {};
          const questions = [];
          for (const asked of [question, second]) {
            const answer = input.answers?.[asked.id];
            if (answer === undefined) {
              questions.push(asked);
              continue;
            }
            if (
              !asked.options.some(
                (option) =>
                  option.action === answer.action &&
                  ("to" in option ? option.to === answer.to : true),
              )
            )
              throw Object.assign(new Error("KST_RENAME_ANSWERS_INVALID: not offered"), {
                code: "KST_RENAME_ANSWERS_INVALID",
                fault: "user",
                repair: { id: "answer-shape-rename-questions", params: { reason: "not-offered" } },
              });
            answered[asked.id] = answer;
          }
          return {
            renames: answered[question.id] === undefined ? [] : [renamed],
            questions,
            answered,
          } as never;
        },
      );
      const made = assessment("allow");
      const h = await edits(
        () => h.candidate(made),
        async () => [],
        shapeRenames,
      );
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      const plan = JSON.parse(
        JSON.stringify(
          h.adapter.confirmationPlan!(
            prepared.plan,
            "source-target-preview-confirmation-v1:call",
            undefined,
            { ...answers, [second.id]: { action: "rename", to: "text" } },
            { carried: true },
          ),
        ),
      );
      expect(await h.adapter.save(plan)).toEqual({
        kind: "confirmation-required",
        confirmation: {
          operationId: expect.stringMatching(/^ati1_b3:/u),
          assessmentId: made.assessmentId,
          reasons: [],
          renameQuestions: [second],
          renames: answers,
        },
      });
      // Listed first with no answers, then settled with the one still offered.
      expect(taken).toEqual([undefined, answers]);
      expect(h.commit).not.toHaveBeenCalled();
    });

    /**
     * The adapter over a stand-in rename assessment that lists `questionsOf(answered)` and, as
     * `resolveShapeRenames`, refuses KST_RENAME_ANSWERS_INVALID for two answers renaming onto one name in one scope.
     */
    async function resolving(
      questionsOf: (answered: Record<string, unknown>) => readonly (typeof question)[],
      renameOf: (id: string, to: string) => unknown,
    ) {
      const taken: unknown[] = [];
      const shapeRenames = vi.fn(
        async (
          _target: unknown,
          input: { answers?: Record<string, { action: string; to?: string }> },
        ) => {
          taken.push(input.answers);
          const answered: Record<string, { action: string; to?: string }> = {};
          for (;;) {
            const listed = questionsOf(answered).filter(
              (asked) => !Object.hasOwn(answered, asked.id),
            );
            const settled = listed.filter((asked) => input.answers?.[asked.id] !== undefined);
            if (settled.length === 0) {
              const targets = Object.entries(answered).flatMap(([id, answer]) =>
                answer.to === undefined
                  ? []
                  : [`${id.split("/").slice(1, -1).join("/")}/${answer.to}`],
              );
              if (new Set(targets).size !== targets.length)
                throw Object.assign(
                  new Error("KST_RENAME_ANSWERS_INVALID: both rename onto one name"),
                  {
                    code: "KST_RENAME_ANSWERS_INVALID",
                    fault: "user",
                    repair: {
                      id: "answer-shape-rename-questions",
                      params: { reason: "duplicate-to" },
                    },
                  },
                );
              return {
                renames: Object.entries(answered).flatMap(([id, answer]) =>
                  answer.to === undefined ? [] : [renameOf(id, answer.to)],
                ),
                questions: listed,
                answered,
              } as never;
            }
            for (const asked of settled) answered[asked.id] = input.answers![asked.id]!;
          }
        },
      );
      const made = assessment("allow");
      const h = await edits(
        () => h.candidate(made),
        async () => [],
        shapeRenames,
      );
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      const carrying = (renames: Record<string, unknown>) =>
        JSON.parse(
          JSON.stringify(
            h.adapter.confirmationPlan!(
              prepared.plan,
              "source-target-preview-confirmation-v1:call",
              undefined,
              renames as never,
              { carried: true },
            ),
          ),
        );
      return { ...h, taken, carrying, assessmentId: made.assessmentId };
    }

    it("drops carried rename answers that rename onto one name, and asks their questions again", async () => {
      const notes = { ...question, id: "rename/field/Todo/notes", from: "notes" };
      const memo = { ...question, id: "rename/field/Todo/memo", from: "memo" };
      const h = await resolving(
        () => [memo, notes],
        () => renamed,
      );
      const onto = { action: "rename", to: "name" };
      expect(await h.adapter.save(h.carrying({ [notes.id]: onto, [memo.id]: onto }))).toEqual({
        kind: "confirmation-required",
        confirmation: {
          operationId: expect.stringMatching(/^ati1_b3:/u),
          assessmentId: h.assessmentId,
          reasons: [],
          renameQuestions: [memo, notes],
        },
      });
      expect(h.taken).toEqual([undefined]);
      expect(h.commit).not.toHaveBeenCalled();
    });

    it("takes a carried field answer that a carried collection answer lists, and saves with both", async () => {
      const collection = {
        id: "rename/entity/Todo",
        kind: "entity" as const,
        from: "Todo",
        options: [{ action: "rename" as const, to: "Task" }, { action: "unrelated" as const }],
      };
      const field = { ...question, id: "rename/field/Task/title", entity: "Task" };
      const h = await resolving(
        (answered) =>
          (answered[collection.id] === undefined ? [collection] : [collection, field]) as never,
        (id, to) =>
          id === collection.id
            ? { kind: "entity", from: "Todo", to }
            : { kind: "field", entity: "Task", from: "title", to },
      );
      h.land();
      const given = {
        [collection.id]: { action: "rename", to: "Task" },
        [field.id]: { action: "rename", to: "name" },
      };
      expect(await h.adapter.save(h.carrying(given))).toEqual({
        kind: "saved",
        basis: expect.anything(),
      });
      expect(h.taken).toEqual([undefined, { [collection.id]: given[collection.id] }, given]);
      expect(h.commit).toHaveBeenCalledOnce();
    });

    it("asks again beside KST_RENAME_ANSWERS_INVALID when two answers take one name", async () => {
      const duplicate = Object.assign(
        new Error("KST_RENAME_ANSWERS_INVALID: both rename onto name"),
        {
          code: "KST_RENAME_ANSWERS_INVALID",
          fault: "user",
          repair: {
            id: "answer-shape-rename-questions",
            params: { reason: "duplicate-to", to: "name" },
          },
        },
      );
      const h = await renaming();
      h.shapeRenames.mockRejectedValueOnce(duplicate);
      expect(await h.adapter.save(confirmed(h, {}, answers))).toMatchObject({
        kind: "confirmation-required",
        confirmation: { renameQuestions: [question] },
        diagnostics: [
          { code: "KST_RENAME_ANSWERS_INVALID", repair: { params: { reason: "duplicate-to" } } },
        ],
      });
      expect(h.commit).not.toHaveBeenCalled();
    });
  });

  // A batch goes through the same gate arm as the element edit, so it shares that harness.
  describe("project batches (prepareBatch)", () => {
    const outcomes = [{ changed: true }, { changed: false }, { changed: true }];

    it("assesses the batch without revision metadata; its save, and a lost-lease replay's, commits the metadata it is given", async () => {
      const metadata = { title: "Add the task list", description: "Tasks", milestoneId: null };
      const h = await edits(() => ({
        ...h.candidate(assessment("allow")),
        templateFill: { ...h.templateFill, entries: outcomes },
      }));
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      expect(h.assess.mock.calls[0]![0]).not.toHaveProperty("metadata");
      expect(prepared.plan).toMatchObject({ batch });
      expect(prepared.plan).not.toHaveProperty("metadata");
      await h.adapter.save(prepared.plan, { metadata });
      expect(h.commit.mock.calls[0]![3]).toBe("agent");
      expect(h.commit.mock.calls[0]![4]).toEqual(metadata);
      // The live preparation is spent: the stored plan is planned again, still without metadata.
      const replayed = JSON.parse(JSON.stringify(prepared.plan));
      expect(h.adapter.preparedCandidate!(replayed)).toBeUndefined();
      await h.adapter.save(replayed, { metadata });
      expect(h.assess).toHaveBeenCalledTimes(2);
      expect(h.assess.mock.calls[1]![0]).not.toHaveProperty("metadata");
      expect(h.commit.mock.calls[1]![4]).toEqual(metadata);
    });

    it("commits a save under Helm's projection attachment as a Studio edit, under any other as the agent's", async () => {
      const h = await edits(() => ({
        ...h.candidate(assessment("allow")),
        templateFill: { ...h.templateFill, entries: outcomes },
      }));
      // A save records its attachment hashed, as source-target authoring passes it.
      for (const attachment of [HELM_PROJECTION_ATTACHMENT_KEY, "mcp-session"].map(
        sourceTargetAttachmentIdV1,
      )) {
        const prepared = await h.adapter.prepareBatch!(batch, h.observed);
        if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
        await h.adapter.save(prepared.plan, {
          invocation: { invocationId: `save-${attachment}`, attachment, fingerprint: "f" },
        });
      }
      expect(h.commit.mock.calls.map((call) => call[3])).toEqual(["studio", "agent"]);
    });

    it("keeps a step's refused candidate as a basis plan: only a step asks, the next batch derives from it, and its release forgets it", async () => {
      const kept = Object.freeze({ prepared: Object.freeze({ preparedId: "kept" }) });
      let refuse = true;
      const h = await edits(() =>
        refuse
          ? {
              kind: "refused",
              stage: "preparation",
              diagnostics: [h.held],
              basis: kept,
              templateFill: { ...h.templateFill, entries: outcomes },
            }
          : {
              ...h.candidate(assessment("allow")),
              templateFill: { ...h.templateFill, entries: outcomes },
            },
      );
      const refused = await h.adapter.prepareBatch!(batch, h.observed, undefined, undefined, true);
      if (refused.kind !== "refused" || refused.basis === undefined)
        throw new Error(JSON.stringify(refused));
      expect(refused.diagnostics).toMatchObject([{ code: "KST_INTERNAL_FAULT" }]);
      expect(h.assess.mock.calls[0]![0]).toMatchObject({ keepRefused: true });
      expect(h.assess.mock.calls[0]![0]).not.toHaveProperty("derivationBasis");
      refuse = false;
      const next = await h.adapter.prepareBatch!(batch, h.observed, undefined, refused.basis);
      expect(next.kind).toBe("prepared");
      expect(h.assess.mock.calls[1]![0]).toMatchObject({ derivationBasis: kept });
      expect(h.assess.mock.calls[1]![0]).not.toHaveProperty("keepRefused");
      await h.adapter.releasePrepared!(refused.basis);
      await h.adapter.prepareBatch!(batch, h.observed, undefined, refused.basis);
      expect(h.assess.mock.calls[2]![0]).not.toHaveProperty("derivationBasis");
    });

    it("forwards the assessment's skipped checks when an entry created something or NF was kept, and not for a batch of edits", async () => {
      const skippedChecks = { normalization: ["src/Page.tsx"], moduleTypeChecks: [] };
      const none = { normalization: [], moduleTypeChecks: [] };
      const made = [{ changed: true, covered: true, name: "Page", declared: [] }];
      for (const [entries, skipped, expected] of [
        [made, skippedChecks, { skippedChecks }],
        // A `checked` removal batch creates nothing but keeps its changed modules' NF.
        [outcomes, skippedChecks, { skippedChecks }],
        [outcomes, none, {}],
      ] as const) {
        const h = await edits(() => ({
          ...h.candidate(assessment("allow")),
          templateFill: { ...h.templateFill, entries, skippedChecks: skipped },
        }));
        const prepared = await h.adapter.prepareBatch!(batch, h.observed);
        if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
        expect(prepared.entries).toEqual(entries);
        expect(prepared).toMatchObject(expected);
        if (Object.keys(expected).length === 0)
          expect(prepared).not.toHaveProperty("skippedChecks");
      }
    });

    it("rebuilds a lost preparation from the retained batch, byte for byte, and refuses when its assessment changed", async () => {
      let next = assessment("allow");
      const h = await edits(() => ({
        ...h.candidate(next),
        templateFill: { ...h.templateFill, entries: outcomes },
      }));
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      expect(prepared.entries).toEqual(outcomes);
      expect(h.assess).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: "project-operations", fill: { snapshot, batch } }),
        expect.any(AbortSignal),
      );
      // The plan keeps the whole batch with its facts, the entry that changed nothing included.
      expect(prepared.plan).toMatchObject({ basis: snapshot, batch });
      // The live preparation commits as it is.
      expect(await h.adapter.save(prepared.plan)).toEqual({
        kind: "refused",
        diagnostics: [h.held],
      });
      expect(h.assess).toHaveBeenCalledTimes(1);
      expect(h.commit).toHaveBeenCalledTimes(1);
      // Its lease is gone after the attempt: the stored plan's batch is planned and executed again as one fill, the same bytes.
      expect(h.adapter.preparedCandidate!(prepared.plan)).toBeUndefined();
      expect(await h.adapter.save(JSON.parse(JSON.stringify(prepared.plan)))).toEqual({
        kind: "refused",
        diagnostics: [h.held],
      });
      expect(h.assess).toHaveBeenCalledTimes(2);
      const [first, second] = h.assess.mock.calls.map(
        (call) => (call[0].fill as { readonly batch: unknown }).batch,
      );
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect(second).toEqual(batch);
      expect(h.assess.mock.calls[1]![0]).toMatchObject({ kind: "project-operations" });
      expect(h.assess.mock.calls[1]![0]).not.toHaveProperty("metadata");
      expect(h.commit).toHaveBeenCalledTimes(2);
      // Another assessment is another change: nothing is committed.
      next = assessment("allow", "5");
      expect(await h.adapter.save(prepared.plan)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_TARGET_OPERATION_FAILED",
            message: "Retained project save no longer has the same exact admission assessment",
          },
        ],
      });
      expect(h.commit).toHaveBeenCalledTimes(2);
      // A stored plan decodes only a closed batch, and one host operation.
      const plan = prepared.plan as Record<string, unknown>;
      for (const [stored, message] of [
        [{ ...plan, batch: { entries: [] } }, /at least one|non-empty|operations/u],
        [
          { ...plan, batch: { ...batch, facts: { ...facts, extra: {} } } },
          /extra|unknown|unexpected/u,
        ],
        [
          {
            ...plan,
            batch: {
              entries: [
                entries[0],
                { ...entries[1], changes: { repair: { kind: "upgrade", versions: "current" } } },
              ],
            },
          },
          /repair|changes/u,
        ],
        [
          { ...plan, instanceUpdate: { kind: "update", id: "i:fixture", fills: {} } },
          /retains one host operation/u,
        ],
      ] as const) {
        await expect(h.adapter.save(stored as never), String(message)).rejects.toThrow(message);
      }
      expect(h.commit).toHaveBeenCalledTimes(2);
    });

    it("names the refused entry, reports an unchanged batch's entries, and saves a consented plan from the retained batch", async () => {
      const guard = {
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        fault: "user",
        message: "no such instance",
        repair: { id: "list-template-instances", params: { id: "i:fixture" } },
      };
      const refused = await edits(() => ({
        kind: "refused",
        stage: "template-fill",
        diagnostics: [guard],
        entries: [1],
      }));
      expect(await refused.adapter.prepareBatch!(batch, refused.observed)).toEqual({
        kind: "refused",
        diagnostics: [guard],
        entries: [1],
      });
      const unchanged = await edits(() => ({ kind: "unchanged" }));
      expect(await unchanged.adapter.prepareBatch!(batch, unchanged.observed)).toEqual({
        kind: "unchanged",
      });
      const reported = await edits(() => ({
        kind: "unchanged",
        entries: [{ changed: false }, { changed: false }, { changed: false }],
      }));
      expect(await reported.adapter.prepareBatch!(batch, reported.observed)).toEqual({
        kind: "unchanged",
        entries: [{ changed: false }, { changed: false }, { changed: false }],
      });

      const asking = assessment("confirmation-required");
      const h = await edits(() => ({
        ...h.candidate(asking),
        templateFill: { ...h.templateFill, entries: outcomes },
      }));
      const prepared = await h.adapter.prepareBatch!(batch, h.observed);
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      const confirmation = {
        assessmentId: asking.assessmentId,
        reasons: ["removes-authored-objects"],
      };
      expect(h.adapter.confirmationForPlan!(prepared.plan)).toEqual(confirmation);
      // Coverage names the subjects of the plan's own live candidate, a project-operations one.
      const live = h.adapter.preparedCandidate(prepared.plan);
      expect(live).toBeDefined();
      expect(h.adapter.confirmationCoverage!(prepared.plan)).toEqual({
        ...confirmation,
        subjects: [expect.objectContaining({ reason: "removes-authored-objects" })],
      });
      expect(h.admissionReasonSubjects).toHaveBeenCalledExactlyOnceWith(live);
      // A reason the host names no subject for is not covered.
      h.admissionReasonSubjects.mockReturnValueOnce(undefined as never);
      expect(h.adapter.confirmationCoverage!(prepared.plan)).toBeUndefined();
      // A released preparation has no live candidate: nothing is covered, and nothing throws.
      await h.adapter.releasePrepared(prepared.plan);
      expect(h.adapter.confirmationCoverage!(prepared.plan)).toBeUndefined();
      expect(h.admissionReasonSubjects).toHaveBeenCalledTimes(2);
      expect(await h.adapter.save(prepared.plan)).toMatchObject({
        kind: "confirmation-required",
        confirmation,
      });
      expect(h.commit).not.toHaveBeenCalled();
      // One approval is of the whole batch.
      const consented = h.adapter.confirmationPlan!(
        prepared.plan,
        "source-target-agent-confirmation-v1:test",
      );
      expect(consented).toMatchObject({
        batch,
        consent: {
          assessmentId: asking.assessmentId,
          confirmationId: "source-target-agent-confirmation-v1:test",
        },
      });
      expect(await h.adapter.save(consented)).toEqual({ kind: "refused", diagnostics: [h.held] });
      expect(h.assess.mock.calls.at(-1)![0]).toMatchObject({
        kind: "project-operations",
        fill: { snapshot, batch },
      });
      expect(h.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          assessmentId: asking.assessmentId,
          confirmationId: "source-target-agent-confirmation-v1:test",
        },
        expect.any(AbortSignal),
        "agent",
        undefined,
        undefined,
        { prospective: expect.any(Function) },
      );
    });
  });
});
