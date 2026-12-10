import { describe, expect, test, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INSTALLED_CHECKER_WITNESS_RENDERER_REVISION,
  type InstalledCheckerProofAuthorityV1,
  type InstalledCheckerSourceDocumentV1,
  type InstalledCheckerStartupWorkV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledCheckerVerdictProofV1,
  type InstalledCheckerWorkV1,
  type OptimisticCheckTargetV1,
} from "@karst/ts-checker";
import { admitCompleteCanonicalProjectSource } from "@karst/atlas";
import {
  createFsCandidateTypingsPublisher,
  generateProjectCollectionTypings,
} from "../src/project-collection-typings.js";
import { normalizedSourceFileForDerivedV1 } from "../src/project-derive.js";

import {
  createProjectInstalledCheckerVerdictProviderV1,
  projectInstalledCheckerAuthorityComponentV1,
  projectInstalledCheckerImportResolutionComponentV1,
  projectInstalledCheckerParserCompilerComponentV1,
  replaceProjectInstalledCheckerContextV1,
  requireSelectedProjectInstalledCheckerEcosystemV1,
  type ProjectInstalledCheckerAuthorityAcquisitionWorkV1,
  type ProjectInstalledCheckerBackendFactoryV1,
} from "../src/project-installed-checker-verdict.js";
import {
  derivationAuthorityComponentV1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { deriveColdProjectFacts, type ColdFactSnapshot } from "../src/project-revision-preparer.js";
import type { DerivationAuthorityKindV1 } from "../src/project-revision-values.js";
import type { ProjectOperationsDerivationV1 } from "../src/project-template-fill.js";

/**
 * Proof authorities issued by the simulated backend below. A real proof is authenticated by the
 * backend that issued it; the simulation registers its own here, and every other proof keeps the
 * real lookup.
 */
const simulatedProofs = vi.hoisted(() => new WeakMap<object, unknown>());
vi.mock("@karst/ts-checker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/ts-checker")>();
  return {
    ...actual,
    installedCheckerVerdictProofAuthorityV1: (proof: InstalledCheckerVerdictProofV1) =>
      (simulatedProofs.get(proof) as InstalledCheckerProofAuthorityV1 | undefined) ??
      actual.installedCheckerVerdictProofAuthorityV1(proof),
  };
});

const zeroAcquisition = Object.freeze(
  Object.fromEntries(
    [
      "installedPackageEntriesVisited",
      "installedExportEntriesVisited",
      "installedFileEntriesVisited",
      "installedNativeBindingEntriesVisited",
      "fileReadsStarted",
      "fileReadsCompleted",
      "fileBytesRead",
      "base64DecodesStarted",
      "base64DecodesCompleted",
      "base64BytesDecoded",
      "hashesStarted",
      "hashesCompleted",
      "hashBytes",
      "parsesStarted",
      "parsesCompleted",
      "closureEntriesVisited",
      "closureEdgesVisited",
      "metadataScansStarted",
      "metadataScansCompleted",
      "metadataEntriesVisited",
      "identityHashesStarted",
      "identityHashesCompleted",
      "identityHashBytes",
    ].map((key) => [key, 0]),
  ),
) as unknown as ProjectInstalledCheckerAuthorityAcquisitionWorkV1;
const zeroStartup = Object.freeze({}) as InstalledCheckerStartupWorkV1;
const zeroCheck = Object.freeze({}) as InstalledCheckerWorkV1;

function context() {
  const authority = <K extends DerivationAuthorityKindV1>(kind: K, name: string) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        derivationAuthorityComponentV1({
          revision: 1,
          name,
          version: "1",
          bytes: new TextEncoder().encode(name),
        }),
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler", "parser"),
    catalogContracts: authority("catalog-contracts", "catalog"),
    importResolution: authority("import-resolution", "imports"),
    correspondenceImpact: authority("correspondence-impact", "correspondence"),
    claimExtraction: authority("claim-extraction", "claims"),
    authorityInputDerivation: authority("authority-input-derivation", "authority-input"),
    preparationAlgorithm: authority("preparation-algorithm", "preparation"),
  });
}

function factory(
  digit: string,
  closed: { value: boolean },
  open?: InstalledCheckerVerdictBackendV1["open"],
): ProjectInstalledCheckerBackendFactoryV1 {
  const authorityId = `b3:${digit.repeat(32)}` as const;
  const backend = {
    authorityId,
    get closed() {
      return closed.value;
    },
    async open(...args: Parameters<InstalledCheckerVerdictBackendV1["open"]>) {
      if (open !== undefined) return open(...args);
      return Object.freeze({
        kind: "held" as const,
        diagnostics: Object.freeze([
          Object.freeze({
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system" as const,
            message: "test hold",
            tsCode: 0,
            repair: Object.freeze({
              id: "fix-verdict-lane-config",
              params: Object.freeze({ tsCode: 0 }),
            }),
          }),
        ]),
        work: zeroCheck,
      });
    },
    async prepare() {
      throw new Error("not reached");
    },
    async settle() {
      throw new Error("not reached");
    },
    async close() {
      closed.value = true;
    },
  } as unknown as InstalledCheckerVerdictBackendV1;
  return Object.freeze({
    authorityId,
    acquisitionWork: zeroAcquisition,
    servingProjection: Object.freeze({ topicNames: Object.freeze([]) }),
    parserCompilerComponent: projectInstalledCheckerParserCompilerComponentV1(
      `b3:${"a".repeat(32)}`,
    ),
    importResolutionComponent: projectInstalledCheckerImportResolutionComponentV1(authorityId),
    async create() {
      return Object.freeze({ kind: "ready" as const, backend, work: zeroStartup });
    },
  });
}

describe("installed checker authority epochs", () => {
  test("same membership stays warm and changed membership closes before replacement opening", async () => {
    const firstClosed = { value: false };
    const secondClosed = { value: false };
    const first = factory("1", firstClosed);
    const second = factory("2", secondClosed);
    const provider = createProjectInstalledCheckerVerdictProviderV1(
      Object.freeze({
        select: (roster: readonly string[]) =>
          Object.freeze({
            factory: roster[0] === "second" ? second : first,
            evidence:
              roster.length === 0
                ? null
                : Object.freeze({
                    installedGraphIdentity:
                      `b3:${(roster[0] === "second" ? "4" : "3").repeat(32)}` as const,
                    sortedRequestedSpecifiers: roster,
                  }),
          }),
      }),
    );
    const base = context();
    const selected = await provider.select(["first"], base);
    expect(selected.sortedRequestedSpecifiers).toEqual(["first"]);
    expect(selected.evidence).toEqual({
      installedGraphIdentity: `b3:${"3".repeat(32)}`,
      sortedRequestedSpecifiers: ["first"],
    });
    const facts = {
      claimAuthorities: { parserCompiler: [first.parserCompilerComponent!.contentId] },
      source: { source: { files: [] }, manifest: { manifestId: "sm1_b3:test" } },
      derived: { files: [], exports: [] },
    } as unknown as ColdFactSnapshot;
    const opening = await provider.opening(facts, [], new AbortController().signal);
    expect(opening.kind).toBe("held");
    const same = await provider.select(["first"], selected.context);
    expect(same.authorityChanged).toBe(false);
    expect(firstClosed.value).toBe(false);
    const changed = await provider.select(["second"], same.context);
    expect(changed.authorityChanged).toBe(true);
    expect(firstClosed.value).toBe(true);
    expect(secondClosed.value).toBe(false);
    // A changed authority has no verdict to adopt: `adopting` runs the complete check, which the
    // test backend holds; it has no `adopt` to reach.
    expect(await provider.adopting(facts, [], new AbortController().signal)).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", message: "test hold" }],
    });
    await expect(provider.select(["second", "first"], changed.context)).rejects.toThrow(
      /sorted, unique and non-empty/u,
    );
    await provider.reset();
  });

  test("refuses selector evidence that differs from the requested roster", async () => {
    const closed = { value: false };
    const selected = factory("5", closed);
    const provider = createProjectInstalledCheckerVerdictProviderV1(
      Object.freeze({
        select: () =>
          Object.freeze({
            factory: selected,
            evidence: Object.freeze({
              installedGraphIdentity: `b3:${"6".repeat(32)}` as const,
              sortedRequestedSpecifiers: Object.freeze(["other"]),
            }),
          }),
      }),
    );
    await expect(provider.select(["requested"], context())).rejects.toThrow(
      /differs from the requested roster/u,
    );
    await expect(provider.select([], context())).rejects.toThrow(
      /differs from the requested roster/u,
    );
    await provider.reset();
  });
});

describe("emitted ecosystem selection correspondence", () => {
  const graph = `b3:${"7".repeat(32)}` as const;
  const emitted = (roster: readonly string[], installedGraphIdentity: `b3:${string}` = graph) =>
    Object.freeze({ installedGraphIdentity, sortedRequestedSpecifiers: roster });

  test("accepts exactly the selected membership", () => {
    expect(() =>
      requireSelectedProjectInstalledCheckerEcosystemV1(
        { sortedRequestedSpecifiers: [], evidence: null },
        null,
      ),
    ).not.toThrow();
    expect(() =>
      requireSelectedProjectInstalledCheckerEcosystemV1(
        { sortedRequestedSpecifiers: ["a"], evidence: emitted(["a"]) },
        emitted(["a"]),
      ),
    ).not.toThrow();
    // A fixed backend factory resolves no graph; the roster still binds.
    expect(() =>
      requireSelectedProjectInstalledCheckerEcosystemV1(
        { sortedRequestedSpecifiers: ["a"], evidence: null },
        emitted(["a"]),
      ),
    ).not.toThrow();
  });

  test.each([
    ["a missing bundle", ["a"], null],
    ["an unrequested bundle", [], ["a"]],
    ["another roster", ["a"], ["a", "b"]],
  ] as const)("holds %s", (_label, roster, emittedRoster) => {
    expect(() =>
      requireSelectedProjectInstalledCheckerEcosystemV1(
        { sortedRequestedSpecifiers: roster, evidence: null },
        emittedRoster === null ? null : emitted(emittedRoster),
      ),
    ).toThrow(/ecosystem/u);
  });

  test("holds another installed graph for the same roster", () => {
    expect(() =>
      requireSelectedProjectInstalledCheckerEcosystemV1(
        { sortedRequestedSpecifiers: ["a"], evidence: emitted(["a"]) },
        emitted(["a"], `b3:${"8".repeat(32)}`),
      ),
    ).toThrow(/installed checker selection/u);
  });
});

describe("installed checker collection declaration projection", () => {
  test("checks exact same-edit declarations without publishing a held candidate", async () => {
    const closed = { value: false };
    const opened: Parameters<InstalledCheckerVerdictBackendV1["open"]>[0][] = [];
    const outputRoot = mkdtempSync(join(tmpdir(), "karst-candidate-types-"));
    const baseFactory = factory("3", closed, async (input) => {
      opened.push(input);
      return Object.freeze({
        kind: "held" as const,
        diagnostics: Object.freeze([
          Object.freeze({
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system" as const,
            message: "captured",
            tsCode: 0,
            repair: Object.freeze({
              id: "fix-verdict-lane-config",
              params: Object.freeze({ tsCode: 0 }),
            }),
          }),
        ]),
        work: zeroCheck,
      });
    });
    const selectedFactory = Object.freeze({
      ...baseFactory,
      candidateTypingsPublisher: createFsCandidateTypingsPublisher({
        outputPath: join(outputRoot, "karst-env.d.ts"),
      }),
    });
    const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selectedFactory);
    const source = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: Object.freeze([
        Object.freeze({
          path: "app/model.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode(
            'import { collection } from "karst/db";\n' +
              'export const Users = collection("users", { name: { type: "text", required: true } });\n',
          ),
        }),
        Object.freeze({
          path: "app/deal.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode(
            [
              'import { collection, find } from "karst/db";',
              'export const Tasks = collection("work-items", { title: { type: "text", required: true }, owner: { type: "relationship", collection: "users" } });',
              'export async function rows() { "use server"; return find({ collection: "work-items", select: { title: true, owner: { select: { name: true } } } }); }',
              "",
            ].join("\n"),
          ),
        }),
      ]),
    });
    const facts = (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
        },
        new AbortController().signal,
      )
    ).facts;
    const provider = createProjectInstalledCheckerVerdictProviderV1(selectedFactory);
    try {
      const attempt = await provider.opening(facts, [], new AbortController().signal);
      expect(attempt.kind).toBe("held");
      expect(opened).toHaveLength(1);
      const documents = opened[0]!.documents;
      expect(documents.map((document) => document.path)).toEqual(["app/deal.ts", "app/model.ts"]);
      const expected = generateProjectCollectionTypings(
        {
          files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
        },
        selectedFactory.servingProjection,
      ).declarations;
      expect(opened[0]!.collectionDeclaration?.source).toBe(expected);
      expect(expected).toContain('readonly "work-items":');
      expect(expected).toContain('readonly "users":');
      expect(existsSync(join(outputRoot, "karst-env.d.ts"))).toBe(false);
    } finally {
      await provider.reset();
      rmSync(outputRoot, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "graph",
      'export const Tasks = collection("tasks", { owner: { type: "relationship", collection: "missing" } });\n',
      "KST_COLLECTION_DECLARATIONS_INVALID",
      { id: "fix-collection-decl", params: expect.objectContaining({ reason: "missing-target" }) },
    ],
    [
      "access rule",
      'export const Team = collection("team", {});\n' +
        'export const Tasks = collection("tasks", { team: { type: "relationship", collection: "team" } }, { access: { read: { path: "team.missing", contains: "$userId" } } });\n',
      "KST_COLLECTION_ACCESS_INVALID",
      {
        id: "fix-collection-access",
        params: { reason: "unknown-path", collection: "tasks", path: "read.path" },
      },
    ],
  ])(
    "refuses an invalid candidate %s without replacing accepted on-disk declarations, and holds its adoption",
    async (_name, declaration, code, repair) => {
      const outputRoot = mkdtempSync(join(tmpdir(), "karst-invalid-types-"));
      const closed = { value: false };
      let opens = 0;
      const baseFactory = factory("4", closed, async () => {
        opens += 1;
        throw new Error("invalid graph reached the checker");
      });
      const selectedFactory = Object.freeze({
        ...baseFactory,
        candidateTypingsPublisher: createFsCandidateTypingsPublisher({
          outputPath: join(outputRoot, "karst-env.d.ts"),
        }),
      });
      const previous = "/** accepted declaration */\n";
      writeFileSync(join(outputRoot, "karst-env.d.ts"), previous);
      const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selectedFactory);
      const source = admitCompleteCanonicalProjectSource({
        revision: 1,
        files: Object.freeze([
          Object.freeze({
            path: "app/schema.ts",
            kind: "module" as const,
            bytes: new TextEncoder().encode(
              'import { collection } from "karst/db";\n' + declaration,
            ),
          }),
        ]),
      });
      const facts = (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source,
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext,
          },
          new AbortController().signal,
        )
      ).facts;
      const provider = createProjectInstalledCheckerVerdictProviderV1(selectedFactory);
      try {
        const attempt = await provider.opening(facts, [], new AbortController().signal);
        expect(attempt.kind).toBe("refused");
        if (attempt.kind !== "refused") return;
        expect(attempt.diagnostics).toContainEqual(
          expect.objectContaining({ code, fault: "user", repair }),
        );
        // An accepted revision passed this generation once; adopting it now holds as a system fault.
        const adopted = await provider.adopting(facts, [], new AbortController().signal);
        expect(adopted).toMatchObject({
          kind: "held",
          diagnostics: [
            {
              code: "KST_TYPE_CHECKER_FAILED",
              fault: "system",
              message: `accepted revision no longer adopts: ${attempt.diagnostics[0]!.message}`,
            },
          ],
        });
        expect(opens).toBe(0);
        expect(readFileSync(join(outputRoot, "karst-env.d.ts"), "utf8")).toBe(previous);
      } finally {
        await provider.reset();
        rmSync(outputRoot, { recursive: true, force: true });
      }
    },
  );
});

describe("installed checker optimistic check target projection", () => {
  const TWO_FILE_SOURCE = Object.freeze({
    "app/model.ts": 'export const label = "model";\n',
    "app/deal.ts": "export const amount = 2;\n",
  });

  function viewTarget(path: string, key: string): OptimisticCheckTargetV1 {
    return Object.freeze({
      kind: "view" as const,
      targetId: `view:${path}:0:1`,
      site: Object.freeze({ start: 0, end: 1 }),
      query: Object.freeze({ span: Object.freeze({ start: 0, end: 1 }) }),
      shape: Object.freeze({ kind: "list" as const, key }),
      diagnostic: Object.freeze({
        path,
        start: 0,
        end: 1,
        mapping: `${path}:0`,
        action: "",
        query: "q1",
      }),
    });
  }

  async function twoFileFacts(derivationContext: ReturnType<typeof context>) {
    const source = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: Object.freeze(
        Object.entries(TWO_FILE_SOURCE).map(([path, text]) =>
          Object.freeze({
            path,
            kind: "module" as const,
            bytes: new TextEncoder().encode(text),
          }),
        ),
      ),
    });
    return (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source,
          assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
          derivationContext,
        },
        new AbortController().signal,
      )
    ).facts;
  }

  /** One capturing fake backend; only the opened documents are under test. */
  function capturing(digit: string) {
    const opened: Parameters<InstalledCheckerVerdictBackendV1["open"]>[0][] = [];
    const selected = factory(digit, { value: false }, async (input) => {
      opened.push(input);
      return Object.freeze({
        kind: "held" as const,
        diagnostics: Object.freeze([
          Object.freeze({
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system" as const,
            message: "captured",
            tsCode: 0,
            repair: Object.freeze({
              id: "fix-verdict-lane-config",
              params: Object.freeze({ tsCode: 0 }),
            }),
          }),
        ]),
        work: zeroCheck,
      });
    });
    return { opened, selected };
  }

  test("attaches the prepared targets per path and an explicit empty roster elsewhere", async () => {
    const { opened, selected } = capturing("6");
    const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selected);
    const facts = await twoFileFacts(derivationContext);
    const provider = createProjectInstalledCheckerVerdictProviderV1(selected);
    try {
      const target = viewTarget("app/deal.ts", "id");
      const attempt = await provider.opening(
        facts,
        [{ path: "app/deal.ts", targets: [target] }],
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("held");
      const documents = opened[0]!.documents;
      expect(documents.map((row) => row.path)).toEqual(["app/deal.ts", "app/model.ts"]);
      expect(documents[0]!.optimisticTargets).toEqual([target]);
      // A path with no targets carries an explicit frozen roster, never `undefined`.
      expect(documents[1]!.optimisticTargets).toEqual([]);
      expect(Object.isFrozen(documents[1]!.optimisticTargets)).toBe(true);
    } finally {
      await provider.reset();
    }
  });

  test("an early check sends under the basis roster and adopts prepared targets only when they leave it unchanged", async () => {
    let reply!: () => void;
    const replied = new Promise<void>((resolve) => (reply = resolve));
    const opened: Parameters<InstalledCheckerVerdictBackendV1["open"]>[0][] = [];
    const first = factory("c", { value: false });
    const second = factory("d", { value: false }, async (input) => {
      opened.push(input);
      input.onSent?.();
      await replied;
      return Object.freeze({
        kind: "held" as const,
        diagnostics: Object.freeze([]),
        work: zeroCheck,
      });
    });
    let selected = first;
    const provider = createProjectInstalledCheckerVerdictProviderV1(
      Object.freeze({ select: () => Object.freeze({ factory: selected, evidence: null }) }),
    );
    try {
      await provider.select([], context());
      // A changed authority leaves no accepted proof: the successor opens completely.
      selected = second;
      expect((await provider.select([], context())).authorityChanged).toBe(true);
      const facts = await twoFileFacts(replaceProjectInstalledCheckerContextV1(context(), second));
      const early = provider.earlySuccessor(facts, facts, new AbortController().signal);
      let checked = false;
      void early.checked.then(() => (checked = true));
      // Sent before the reply: the documents carry the basis roster, empty here.
      await early.sent;
      expect(checked).toBe(false);
      expect(opened).toHaveLength(1);
      expect(opened[0]!.documents.map((row) => row.optimisticTargets)).toEqual([[], []]);
      reply();
      const { attempt, adopts } = await early.checked;
      expect(attempt.kind).toBe("held");
      expect(adopts([])).toBe(true);
      expect(adopts([{ path: "app/deal.ts", targets: [] }])).toBe(true);
      expect(adopts([{ path: "app/deal.ts", targets: [viewTarget("app/deal.ts", "id")] }])).toBe(
        false,
      );
      // A roster the late check would hold on is never adopted.
      expect(adopts([{ path: "app/ghost.ts", targets: [] }])).toBe(false);
      expect(
        adopts([
          { path: "app/deal.ts", targets: [] },
          { path: "app/deal.ts", targets: [] },
        ]),
      ).toBe(false);
      // Without a backend the attempt ends before it reads a roster: every roster adopts it.
      await provider.reset();
      const cold = provider.earlySuccessor(facts, facts, new AbortController().signal);
      await cold.sent;
      const unread = await cold.checked;
      expect(unread.attempt.kind).toBe("cold-required");
      expect(unread.adopts([{ path: "app/ghost.ts", targets: [] }])).toBe(true);
    } finally {
      await provider.reset();
    }
  });

  test("holds a target roster naming a path that is not a current module", async () => {
    const { opened, selected } = capturing("7");
    const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selected);
    const facts = await twoFileFacts(derivationContext);
    const provider = createProjectInstalledCheckerVerdictProviderV1(selected);
    try {
      const attempt = await provider.opening(
        facts,
        [{ path: "app/ghost.ts", targets: [viewTarget("app/ghost.ts", "id")] }],
        new AbortController().signal,
      );
      expect(attempt).toMatchObject({
        kind: "held",
        diagnostics: [
          expect.objectContaining({
            code: "KST_TYPE_CHECKER_FAILED",
            message: expect.stringMatching(/not a current module: app\/ghost\.ts/u),
          }),
        ],
      });
      expect(opened).toHaveLength(0);
    } finally {
      await provider.reset();
    }
  });

  test("holds a target roster that names one path twice", async () => {
    const { opened, selected } = capturing("8");
    const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selected);
    const facts = await twoFileFacts(derivationContext);
    const provider = createProjectInstalledCheckerVerdictProviderV1(selected);
    try {
      const attempt = await provider.opening(
        facts,
        [
          { path: "app/deal.ts", targets: [viewTarget("app/deal.ts", "id")] },
          { path: "app/deal.ts", targets: [] },
        ],
        new AbortController().signal,
      );
      expect(attempt).toMatchObject({
        kind: "held",
        diagnostics: [
          expect.objectContaining({
            message: expect.stringMatching(/repeat app\/deal\.ts/u),
          }),
        ],
      });
      expect(opened).toHaveLength(0);
    } finally {
      await provider.reset();
    }
  });
});

describe("installed checker derivation authority components", () => {
  test("bind the witness renderer revision beside the authority identity", () => {
    const authorityId = `b3:${"9".repeat(32)}` as const;
    const bytes = new TextDecoder().decode(
      projectInstalledCheckerAuthorityComponentV1(authorityId).bytes,
    );
    expect(bytes).toContain(authorityId);
    expect(
      bytes.endsWith(`\0witness-renderer-revision:${INSTALLED_CHECKER_WITNESS_RENDERER_REVISION}`),
    ).toBe(true);
    expect(
      new TextDecoder().decode(projectInstalledCheckerParserCompilerComponentV1(authorityId).bytes),
    ).toContain(`witness-renderer-revision:${INSTALLED_CHECKER_WITNESS_RENDERER_REVISION}`);
  });
});

describe("installed checker collection typings re-check set", () => {
  const SCHEMA_IMPORT = 'import { collection } from "karst/db";\n';
  const tasks = (fields = "") =>
    `export const Tasks = collection("tasks", { title: { type: "text" }${fields} });\n`;
  const clients = (fields = "") =>
    `export const Clients = collection("clients", { name: { type: "text" }${fields} });\n`;
  const reader = (name: string) =>
    `"use server";\nimport { find } from "karst/db";\nexport async function rows() {\n  return find({ collection: "${name}" });\n}\n`;
  /** `tasks` and `clients` are unrelated; each has one module that reads it. */
  const BASE = Object.freeze({
    "app/clients.ts": reader("clients"),
    "app/schema.ts": SCHEMA_IMPORT + tasks() + clients(),
    "app/seed.ts": "export const seed = 1;\n",
    "app/tasks.ts": reader("tasks"),
  });
  const TASKS_CHANGED = ["app/schema.ts", "app/tasks.ts"];

  /**
   * A checker backend that checks nothing and passes every candidate, with a proof the provider
   * validates like a real one: it holds the compiler's current documents, applies a delta, and
   * observes the touched and queried paths. Like the real backend, a changed path it is not asked
   * about must be a created module the template proof covers. `queried` records each `prepare`'s
   * affected paths.
   */
  function simulated(digit: string) {
    const queried: (readonly string[])[] = [];
    const backends: { closed: boolean }[] = [];
    const authorityId = `b3:${digit.repeat(32)}` as const;
    const create = () => {
      let current = new Map<string, InstalledCheckerSourceDocumentV1>();
      let pending: Map<string, InstalledCheckerSourceDocumentV1> | undefined;
      const state = { closed: false };
      backends.push(state);
      const issue = (
        input: Readonly<{
          sourceManifestId: string;
          collectionDeclaration?: Readonly<{ sourceSha256: `sha256:${string}` }>;
        }>,
        basis: InstalledCheckerVerdictProofV1 | undefined,
        invalidationKind: "complete" | "affected",
        queryPaths: readonly string[],
        touched: readonly string[],
        documents: ReadonlyMap<string, InstalledCheckerSourceDocumentV1>,
      ) => {
        pending = new Map(documents);
        const observed = [...new Set([...touched, ...queryPaths])].sort();
        const collectionDeclarationSha256 = input.collectionDeclaration!.sourceSha256;
        const candidate = Object.freeze({
          revision: 1 as const,
          authorityId,
          sourceManifestId: input.sourceManifestId,
          queriedPaths: queryPaths,
          invalidationKind,
          verdict: "checked" as const,
          ok: true,
          collectionDeclarationSha256,
        }) as InstalledCheckerVerdictProofV1;
        simulatedProofs.set(candidate, {
          sourceManifestId: input.sourceManifestId,
          ...(basis === undefined ? {} : { basisSourceManifestId: basis.sourceManifestId }),
          queriedPaths: queryPaths,
          invalidationKind,
          sourceObservations: observed.map((path) => {
            const document = documents.get(path);
            return document === undefined
              ? { path, kind: "absent" }
              : { path, kind: "present", sourceSha256: document.sourceSha256 };
          }),
          targetObservations: observed.flatMap((path) => {
            const document = documents.get(path);
            return document === undefined
              ? []
              : [
                  {
                    path,
                    componentTargets: document.componentTargets,
                    optimisticTargets: document.optimisticTargets,
                  },
                ];
          }),
          diagnostics: [],
          collectionDeclarationSha256,
        });
        return Object.freeze({
          kind: "checked" as const,
          candidate,
          verdict: Object.freeze({ ok: true, diagnostics: Object.freeze([]), durationMs: 0 }),
          work: zeroCheck,
        });
      };
      const opened = async (input: Parameters<InstalledCheckerVerdictBackendV1["open"]>[0]) => {
        const documents = new Map(input.documents.map((row) => [row.path, row] as const));
        return issue(input, undefined, "complete", [...documents.keys()].sort(), [], documents);
      };
      const backend = {
        authorityId,
        get closed() {
          return state.closed;
        },
        open: opened,
        adopt: opened,
        async prepare(input: Parameters<InstalledCheckerVerdictBackendV1["prepare"]>[0]) {
          const documents = new Map(current);
          for (const change of input.changes) {
            if (change.kind === "deleted") documents.delete(change.path);
            else documents.set(change.path, change);
          }
          const queryPaths =
            input.invalidation.kind === "complete"
              ? [...documents.keys()].sort()
              : input.invalidation.paths;
          for (const change of input.changes) {
            if (
              change.kind !== "deleted" &&
              !queryPaths.includes(change.path) &&
              !(change.kind === "created" && input.coveredNewModule?.(change.path, change.source))
            )
              throw new Error(`affected diagnostics omit ${change.path}`);
          }
          queried.push(queryPaths);
          return issue(
            input,
            input.basis,
            input.invalidation.kind,
            queryPaths,
            input.changes.map((change) => change.path),
            documents,
          );
        },
        async settle(_candidate: unknown, disposition: "accepted" | "abandoned") {
          if (disposition === "accepted") current = pending!;
          pending = undefined;
          return Object.freeze({ kind: "settled" as const, work: zeroCheck });
        },
        async close() {
          state.closed = true;
        },
      } as unknown as InstalledCheckerVerdictBackendV1;
      return Object.freeze({ kind: "ready" as const, backend, work: zeroStartup });
    };
    const selected: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
      authorityId,
      acquisitionWork: zeroAcquisition,
      servingProjection: Object.freeze({ topicNames: Object.freeze([]) }),
      parserCompilerComponent: projectInstalledCheckerParserCompilerComponentV1(
        `b3:${"a".repeat(32)}`,
      ),
      importResolutionComponent: projectInstalledCheckerImportResolutionComponentV1(authorityId),
      create: async () => create(),
    });
    const derivationContext = replaceProjectInstalledCheckerContextV1(context(), selected);
    const derive = async (
      files: Readonly<Record<string, string>>,
      predecessor?: ColdFactSnapshot,
    ): Promise<ColdFactSnapshot> => {
      const changed =
        predecessor === undefined
          ? []
          : Object.keys(files).filter((path) => {
              const prior = predecessor.source.source.files.find((file) => file.path === path);
              return prior === undefined || new TextDecoder().decode(prior.bytes) !== files[path];
            });
      return (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: admitCompleteCanonicalProjectSource({
              revision: 1,
              files: Object.freeze(
                Object.entries(files).map(([path, text]) =>
                  Object.freeze({
                    path,
                    kind: "module" as const,
                    bytes: new TextEncoder().encode(text),
                  }),
                ),
              ),
            }),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext,
            ...(predecessor === undefined
              ? {}
              : { predecessorFacts: predecessor, changedSourcePaths: changed }),
          },
          new AbortController().signal,
        )
      ).facts;
    };
    return { selected, queried, backends, derive };
  }

  type Provider = ReturnType<typeof createProjectInstalledCheckerVerdictProviderV1>;
  const signal = () => new AbortController().signal;
  async function accept(
    provider: Provider,
    attempt: Awaited<ReturnType<Provider["opening"]>>,
  ): Promise<InstalledCheckerVerdictProofV1> {
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt));
    expect(await provider.settle(attempt.candidate, "accepted")).toMatchObject({
      kind: "settled",
    });
    return attempt.candidate;
  }
  /** The base revision opened and accepted, then a `clients` field added and checked. */
  async function clientsChanged(digit: string) {
    const harness = simulated(digit);
    const provider = createProjectInstalledCheckerVerdictProviderV1(harness.selected);
    const base = await harness.derive(BASE);
    await accept(provider, await provider.opening(base, [], signal()));
    const clientsFiles = {
      ...BASE,
      "app/schema.ts": SCHEMA_IMPORT + tasks() + clients(', email: { type: "text" }'),
    };
    const next = await harness.derive(clientsFiles, base);
    const attempt = await provider.successor(base, next, [], signal());
    expect(harness.queried.at(-1)).toEqual(["app/clients.ts", "app/schema.ts"]);
    if (attempt.kind !== "checked") throw new Error(JSON.stringify(attempt));
    return { ...harness, provider, base, clientsFiles, next, attempt };
  }

  test("after an accepted successor, compares against the successor's entries", async () => {
    const { provider, derive, queried, clientsFiles, next, attempt } = await clientsChanged("b");
    try {
      await accept(provider, attempt);
      const files = {
        ...clientsFiles,
        "app/schema.ts":
          SCHEMA_IMPORT +
          tasks(', done: { type: "boolean" }') +
          clients(', email: { type: "text" }'),
      };
      await accept(
        provider,
        await provider.successor(next, await derive(files, next), [], signal()),
      );
      // Against the base entries `clients` would differ too.
      expect(queried.at(-1)).toEqual(TASKS_CHANGED);
    } finally {
      await provider.reset();
    }
  });

  test("after an abandoned successor, compares against the still-accepted entries", async () => {
    const { provider, derive, queried, base, attempt } = await clientsChanged("c");
    try {
      expect(await provider.settle(attempt.candidate, "abandoned")).toMatchObject({
        kind: "settled",
      });
      const files = {
        ...BASE,
        "app/schema.ts": SCHEMA_IMPORT + tasks(', done: { type: "boolean" }') + clients(),
      };
      await accept(
        provider,
        await provider.successor(base, await derive(files, base), [], signal()),
      );
      // Against the abandoned candidate's entries `clients` would differ too.
      expect(queried.at(-1)).toEqual(TASKS_CHANGED);
    } finally {
      await provider.reset();
    }
  });

  test.each(["a reset", "a lost backend"])(
    "after %s, the recovery adoption's entries are the basis",
    async (loss) => {
      const harness = await clientsChanged(loss === "a reset" ? "d" : "e");
      const { provider, derive, queried, backends, clientsFiles, next } = harness;
      try {
        // The provider still holds the base entries; recovery adopts the `clients` revision.
        if (loss === "a reset") await provider.reset();
        else backends.at(-1)!.closed = true;
        const files = {
          ...clientsFiles,
          "app/schema.ts":
            SCHEMA_IMPORT +
            tasks(', done: { type: "boolean" }') +
            clients(', email: { type: "text" }'),
        };
        const candidate = await derive(files, next);
        expect(await provider.successor(next, candidate, [], signal())).toMatchObject({
          kind: "cold-required",
        });
        await accept(provider, await provider.adopting(next, [], signal()));
        expect(backends).toHaveLength(2);
        await accept(provider, await provider.successor(next, candidate, [], signal()));
        expect(queried.at(-1)).toEqual(TASKS_CHANGED);
      } finally {
        await provider.reset();
      }
    },
  );

  test("checks a created module that reads an affected collection, directly or through an import, and keeps the template proof of another", async () => {
    const harness = simulated("f");
    const provider = createProjectInstalledCheckerVerdictProviderV1(harness.selected);
    try {
      const base = await harness.derive(BASE);
      await accept(provider, await provider.opening(base, [], signal()));
      const created = {
        "app/new-clients.ts": reader("clients"),
        "app/new-importer.ts":
          'import { rows } from "./new-tasks";\nexport const pending = rows();\n',
        "app/new-tasks.ts": reader("tasks"),
      };
      const files = {
        ...BASE,
        ...created,
        "app/schema.ts": SCHEMA_IMPORT + tasks(', done: { type: "boolean" }') + clients(),
      };
      const templateFill = {
        covered: true,
        newModules: new Set(Object.keys(created)),
        sources: new Map(Object.entries(created)),
        changed: new Set(Object.keys(created)),
        normalization: new Set<string>(),
        moduleTypeChecks: new Set<string>(),
      } as unknown as ProjectOperationsDerivationV1;
      const attempt = await provider.successor(
        base,
        await harness.derive(files, base),
        [],
        signal(),
        templateFill,
      );
      expect(attempt.kind).toBe("checked");
      expect(harness.queried.at(-1)).toEqual([
        "app/new-importer.ts",
        "app/new-tasks.ts",
        ...TASKS_CHANGED,
      ]);
      expect([...templateFill.moduleTypeChecks]).toEqual(["app/new-clients.ts"]);
    } finally {
      await provider.reset();
    }
  });
});
