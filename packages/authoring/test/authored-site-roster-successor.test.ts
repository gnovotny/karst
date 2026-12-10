/**
 * Warm = cold for the next roster an accepted successor builds by changed module
 * (`factAuthoredSiteRosterSuccessorV1`, selected by the preparer's `retainSuccessorRosterV1`): an
 * edited module and the modules that import one derive their rows again, every other module keeps
 * the accepted roster's part. Each case prepares one edit warm and compares the next roster with a
 * cold derivation of the same source by fresh instances of the modules (`vi.resetModules`), so no
 * memo table of this process (retained file rows, roster parts, declaration index parts) can hide a
 * missing input. The warm side runs without `KARST_REUSE_ASSERT`, whose in-process whole-roster
 * check would otherwise answer first.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { hashCanonicalId } from "@karst/crypto";
import { acceptedProjectRevisionIdV2, sourceCompleteAcceptedTransitionV3 } from "@karst/atlas";
import { sourceContentHash } from "@karst/nf-transform";
import { describe, expect, it, vi } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { PreparationRequest } from "../src/project-authoring-input.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
  type ColdFactProvider,
  type DerivationBasisOutcomeV1,
  type DerivationBasisV1,
} from "../src/project-revision-preparer.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";

const E = new TextEncoder();
const SESSION = "roster-successor";
const assets = { revision: 1 as const, assets: [] };
const id = <P extends string>(prefix: P, value: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(value));

type Files = Readonly<Record<string, string>>;
type ProjectSource = Parameters<typeof deriveColdProjectFacts>[0]["source"];
const project = (files: Files): ProjectSource => ({
  revision: 1,
  files: Object.entries(files)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, text]) => ({ path, kind: "module" as const, bytes: E.encode(text) })),
});

const context = resolvedDerivationContextV1({
  revision: 1,
  admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
  ...(Object.fromEntries(
    [
      "parser-compiler",
      "catalog-contracts",
      "import-resolution",
      "correspondence-impact",
      "claim-extraction",
      "authority-input-derivation",
      "preparation-algorithm",
    ].map((kind) => [
      kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
      derivationAuthorityV1({
        revision: 1,
        kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
        components: [
          { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
        ],
      }),
    ]),
  ) as unknown as Omit<
    Parameters<typeof resolvedDerivationContextV1>[0],
    "revision" | "admissionConfiguration"
  >),
});

const coldInput = (files: Files) => ({
  recordStore: { readCatalogRecords: () => new Map() },
  source: project(files),
  assets,
  derivationContext: context,
});

async function material(files: Files): Promise<ColdAcceptedMaterial> {
  const result = await deriveColdProjectFacts(coldInput(files), new AbortController().signal);
  const head = {
    sessionId: SESSION,
    walEpoch: "wal",
    seq: 0,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    acceptedRevisionId,
    head,
    admissionConfiguration: context.admissionConfiguration,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: context.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared`),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment`),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: deriveAuthoredSiteRoster(result.facts.derived, head).rosterId,
      lineageWitnessIds: [],
    },
  });
  return {
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
  };
}

function provider(value: ColdAcceptedMaterial): ColdFactProvider {
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => value.accepted,
    loadAccepted: async () => ({ kind: "loaded", material: value }),
    loadAcceptedTransitionAuthority: async () => ({
      kind: "loaded",
      authority: {
        accepted: value.accepted,
        transition: sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head: value.accepted.head,
            acceptedRevisionId: value.accepted.acceptedRevisionId,
            sourceManifestId: value.accepted.sourceManifestId,
            projectAssetManifestId: value.accepted.projectAssetManifestId,
            normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
          },
        }),
      },
    }),
  };
}

/** A roster as serialized values only: no object of either module graph is compared by identity. */
interface RosterText {
  readonly rosterId: string;
  readonly rows: string;
}

/**
 * Prepare `changes` (text, or null to remove) warm from an accepted `opening`, after preparing each
 * of `primes` from it first (so the per-module outcomes of every module those leave alone are
 * kept). Returns the next roster, or the refusal's codes, the declaration transition, and the work
 * counts of the last preparation, among them the modules the roster built by change derived (none
 * when it was derived whole).
 */
async function warm(
  opening: Files,
  changes: Readonly<Record<string, string | null>>,
  primes: readonly Readonly<Record<string, string | null>>[] = [],
) {
  const initial = await material(opening);
  const preparer = createColdProjectRevisionPreparer(provider(initial));
  const recovered = await preparer.recover(
    { kind: "accepted-revision", acceptedRevision: initial.accepted, derivationContext: context },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  for (const prime of primes) await prepare(initial, preparer, prime);
  const { attempt, counts } = await prepare(initial, preparer, changes);
  const byChange = counts["authoring.authored-site-roster.by-change.modules"] ?? 0;
  if (attempt.kind !== "prepared") {
    const codes =
      "diagnostics" in attempt ? attempt.diagnostics.map((row) => row.code).join(",") : "";
    return { result: `${attempt.kind} ${codes}`, byChange, counts };
  }
  const sites = attempt.prepared.authoredSites!;
  const roster = sites.nextRoster;
  const result: RosterText = { rosterId: roster.rosterId, rows: JSON.stringify(roster.rows) };
  const declarations: DeclarationText = {
    rows: JSON.stringify(sites.declarations),
    candidates: JSON.stringify(sites.declarationCandidates),
  };
  return {
    result,
    head: roster.head,
    byChange,
    counts,
    declarations,
    correspondence: correspondenceText(sites),
    sites,
  };
}

/**
 * Prepare `changes` from `initial` with `KARST_REUSE_ASSERT` off (or `reuseAssert`), counting its
 * work; `basis`, when given, is the derivation basis (a streamed entry's tip).
 */
async function prepare(
  initial: ColdAcceptedMaterial,
  preparer: ReturnType<typeof createColdProjectRevisionPreparer>,
  changes: Readonly<Record<string, string | null>>,
  basis?: DerivationBasisV1,
  reuseAssert: "off" | "assert" = "off",
) {
  const counts: Record<string, number> = {};
  const slot = globalThis as { __karstWorkSinkV1?: unknown };
  const priorSink = slot.__karstWorkSinkV1;
  const priorAssert = process.env["KARST_REUSE_ASSERT"];
  slot.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts[name] = (counts[name] ?? 0) + amount;
    },
    span() {},
    mark() {},
  };
  process.env["KARST_REUSE_ASSERT"] = reuseAssert;
  const attempt = await preparer
    .prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: {
              acceptedRevisionId: initial.accepted.acceptedRevisionId,
              acceptedRecordId: initial.accepted.acceptedRecordId,
            },
            head: initial.accepted.head,
            derivationContextId: context.id,
          },
          changes: await Promise.all(
            Object.entries(changes).map(async ([path, text]) => {
              const prior = initial.source.files.find((file) => file.path === path);
              if (text === null) {
                return {
                  operation: "remove-source-unit",
                  path,
                  expectedContentHash: await sourceContentHash(prior!.bytes),
                };
              }
              return prior === undefined
                ? { operation: "create-source-unit", path, source: E.encode(text) }
                : {
                    operation: "replace-source-unit",
                    path,
                    expectedContentHash: await sourceContentHash(prior.bytes),
                    source: E.encode(text),
                  };
            }),
          ),
        },
        derivationContext: context,
      } as unknown as PreparationRequest,
      new AbortController().signal,
      undefined,
      basis,
    )
    .finally(() => {
      slot.__karstWorkSinkV1 = priorSink;
      if (priorAssert === undefined) delete process.env["KARST_REUSE_ASSERT"];
      else process.env["KARST_REUSE_ASSERT"] = priorAssert;
    });
  return { attempt, counts };
}

/** A declaration transition as serialized values only. */
interface DeclarationText {
  readonly rows: string;
  readonly candidates: string;
}

/** An authored-site correspondence as serialized values only. */
interface CorrespondenceText {
  readonly correspondenceId: string;
  readonly rows: string;
  readonly ambiguity: string;
}

function correspondenceText(sites: {
  readonly correspondence: { readonly correspondenceId: string; readonly authoredSites: unknown };
  readonly ambiguity: unknown;
}): CorrespondenceText {
  return {
    correspondenceId: sites.correspondence.correspondenceId,
    rows: JSON.stringify(sites.correspondence.authoredSites),
    ambiguity: JSON.stringify(sites.ambiguity),
  };
}

/**
 * The declaration transition from `opening` to `next`, derived whole (both inventories and every
 * pass over all modules), and the authored-site correspondence over it, every module matched, by
 * fresh instances of the modules.
 */
async function freshColdTransition(
  opening: Files,
  next: Files,
  head: { readonly sessionId: string; readonly walEpoch: string; readonly seq: number },
): Promise<{ declarations: DeclarationText; correspondence: CorrespondenceText }> {
  vi.resetModules();
  const preparer = await import("../src/project-revision-preparer.js");
  const signal = new AbortController().signal;
  const before = (await preparer.deriveColdProjectFacts(coldInput(opening), signal)).facts;
  const after = (await preparer.deriveColdProjectFacts(coldInput(next), signal)).facts;
  const heads = {
    previousHead: {
      ...head,
      seq: head.seq - 1,
      projectId: before.normalized.revision.normalizedProjectRevisionId,
    },
    nextHead: { ...head, projectId: after.normalized.revision.normalizedProjectRevisionId },
  };
  const evidence = preparer.declarationCorrespondenceEvidenceV1({
    previous: before.derived,
    next: after.derived,
    ...heads,
  });
  const sites = await preparer.prepareStructuredAuthoredSiteCorrespondenceV2({
    previous: before.derived,
    next: after.derived,
    ...heads,
    declarations: evidence.rows,
    declarationCandidates: evidence.candidates,
    previousSource: before.source,
    nextSource: after.source,
    authenticatedOriginMaps: [],
  });
  return {
    declarations: {
      rows: JSON.stringify(evidence.rows),
      candidates: JSON.stringify(evidence.candidates),
    },
    correspondence: correspondenceText(sites),
  };
}

/** `files` derived cold, and its roster at `head`, by fresh instances of the modules. */
async function freshCold(
  files: Files,
  head: { readonly sessionId: string; readonly walEpoch: string; readonly seq: number },
): Promise<RosterText | string> {
  vi.resetModules();
  const preparer = await import("../src/project-revision-preparer.js");
  const occurrences = await import("../src/authored-site-occurrences.js");
  try {
    const { facts } = await preparer.deriveColdProjectFacts(
      coldInput(files),
      new AbortController().signal,
    );
    const roster = occurrences.deriveAuthenticatedAuthoredSiteRoster(facts.derived, {
      ...head,
      projectId: facts.normalized.revision.normalizedProjectRevisionId,
    });
    return { rosterId: roster.rosterId, rows: JSON.stringify(roster.rows) };
  } catch (error) {
    const cause = (error as { cause?: { code?: string }; code?: string }).cause ?? error;
    return `refused ${(cause as { code?: string }).code ?? String(error)}`;
  }
}

const OPENING: Files = {
  "app/card.tsx":
    "export function Card(props: { title: string }) {\n" +
    "  return <section><h1>{props.title}</h1></section>;\n}\n",
  "app/main.tsx":
    'import { Card } from "./card";\nimport { label } from "./util";\n' +
    "export function App() {\n  return <main><Card title={label()} /><p>{label()}</p></main>;\n}\n",
  "app/other.tsx": "export function Other() {\n  return <aside><p>other</p></aside>;\n}\n",
  "app/util.ts": 'export function label(): string {\n  return "a";\n}\n',
};

const API = (directive: string) =>
  `${directive}export async function getTodos(): Promise<string[]> {\n  return [];\n}\n`;

/** `app/main.tsx` renders `Card`, imported through `app/barrel.ts`, which re-exports it. */
const BARREL_OPENING: Files = {
  "app/card.tsx":
    "export function Card(props: { title: string }) {\n  return <section>{props.title}</section>;\n}\n",
  "app/barrel.ts": 'export { Card } from "./card";\n',
  "app/main.tsx":
    'import { Card } from "./barrel";\n' +
    'export function App() {\n  return <main><Card title="x" /></main>;\n}\n',
};

const PANEL =
  "export function Panel(props: { title: string }) {\n  return <article>{props.title}</article>;\n}\n";

/** `opening` with `changes` applied. */
const applied = (opening: Files, changes: Readonly<Record<string, string | null>>): Files =>
  Object.fromEntries(
    Object.entries({ ...opening, ...changes }).flatMap(([path, text]) =>
      text === null ? [] : [[path, text] as const],
    ),
  );

interface Case {
  readonly name: string;
  readonly opening?: Files;
  readonly changes: Readonly<Record<string, string | null>>;
  /** The modules the roster built by change derived; 0 when it was derived whole. */
  readonly byChange: number;
}

describe("the next roster built by changed module", () => {
  it.each<Case>([
    {
      name: "a body edit derives only the edited module",
      changes: {
        "app/card.tsx": OPENING["app/card.tsx"]!.replace("<h1>", "<h2>").replace("</h1>", "</h2>"),
      },
      byChange: 2,
    },
    {
      name: "an import change derives the importer against its new target",
      changes: {
        "app/main.tsx":
          'import { Card } from "./card";\nimport { Other } from "./other";\n' +
          'export function App() {\n  return <main><Card title="x" /><Other /></main>;\n}\n',
      },
      byChange: 1,
    },
    {
      name: "an export changed under an unchanged importer derives the importer",
      changes: {
        "app/card.tsx":
          "export const Card = (props: { title: string }) => <section><h1>{props.title}</h1></section>;\n",
      },
      byChange: 2,
    },
    {
      name: "a default export moved under an unchanged importer re-binds its heads",
      opening: {
        ...OPENING,
        "app/card.tsx": OPENING["app/card.tsx"]! + PANEL + "export default Card;\n",
        "app/other.tsx":
          'import Main from "./card";\nexport function Other() {\n  return <aside><Main title="o" /></aside>;\n}\n',
      },
      changes: {
        "app/card.tsx": OPENING["app/card.tsx"]! + PANEL + "export default Panel;\n",
      },
      byChange: 3,
    },
    {
      name: "an export behind a barrel that turns private refuses as cold does",
      opening: BARREL_OPENING,
      changes: {
        "app/card.tsx":
          "function Card(props: { title: string }) {\n  return <section>{props.title}</section>;\n}\n" +
          'export function Panel() {\n  return <Card title="p" />;\n}\n',
      },
      byChange: 0,
    },
    {
      name: "an export behind a barrel that turns into a private type alias refuses as cold does",
      opening: BARREL_OPENING,
      changes: {
        "app/card.tsx":
          "type Card = { title: string };\n" +
          "export function Panel(props: Card) {\n  return <section>{props.title}</section>;\n}\n",
      },
      byChange: 0,
    },
    {
      name: "an export kind changed two re-exports down derives the importer at the top",
      opening: {
        ...BARREL_OPENING,
        "app/mid.ts": 'export { Card } from "./card";\n',
        "app/barrel.ts": 'export { Card } from "./mid";\n',
      },
      changes: {
        "app/card.tsx":
          "export const Card = (props: { title: string }) => <section>{props.title}</section>;\n",
      },
      byChange: 4,
    },
    {
      name: "a classification change behind a barrel derives the importer whose NF changed",
      opening: {
        "app/api.ts": API(""),
        "app/barrel.ts": 'export { getTodos } from "./api";\n',
        "app/main.ts":
          'import { query } from "@solidjs/router";\nimport { getTodos } from "./barrel";\n' +
          'export const todos = query(getTodos, "todos");\n',
      },
      changes: { "app/api.ts": API('"use server";\n') },
      byChange: 3,
    },
    {
      name: "two edited modules and their importer",
      changes: {
        "app/card.tsx": OPENING["app/card.tsx"]!.replace("<section>", "<section><hr />"),
        "app/util.ts": 'export function label(): string {\n  return "b";\n}\n',
      },
      byChange: 3,
    },
    {
      name: "an added module derives the roster whole",
      changes: { "app/extra.tsx": "export function Extra() {\n  return <nav />;\n}\n" },
      byChange: 0,
    },
    {
      name: "a removed module derives the roster whole",
      changes: { "app/other.tsx": null },
      byChange: 0,
    },
    {
      name: "a renamed module derives the roster whole",
      changes: {
        "app/util.ts": null,
        "app/text.ts": 'export function label(): string {\n  return "a";\n}\n',
        "app/main.tsx": OPENING["app/main.tsx"]!.replace('"./util"', '"./text"'),
      },
      byChange: 0,
    },
    {
      name: "an export removed under an unchanged importer refuses as cold does",
      changes: {
        "app/card.tsx":
          "export function Panel(props: { title: string }) {\n" +
          "  return <section><h1>{props.title}</h1></section>;\n}\n",
      },
      byChange: 0,
    },
  ])("$name", async (row) => {
    const { opening = OPENING, changes, byChange } = row;
    const prepared = await warm(opening, changes);
    const cold = await freshCold(
      applied(opening, changes),
      prepared.head ?? { sessionId: SESSION, walEpoch: "wal", seq: 1 },
    );
    if (typeof cold === "string") expect(prepared.result).toMatch(/^refused /u);
    else expect(prepared.result).toEqual(cold);
    if (typeof cold === "string")
      expect((prepared.result as string).split(" ")[1]).toBe(cold.split(" ")[1]);
    expect(prepared.byChange).toBe(byChange);
  });
});

/** `app/twins.ts` and `app/copy.ts` both declare `shout` with equal content. */
const TWINS: Files = {
  ...OPENING,
  "app/copy.ts": 'export function shout(): string {\n  return "hey";\n}\n',
  "app/text.ts": 'export function quiet(): string {\n  return "q";\n}\n',
  "app/util.ts":
    'export function label(): string {\n  return "a";\n}\n' +
    'export function shout(): string {\n  return "hey";\n}\n',
};

/** `app/list.tsx` renders `<Loop>` (`For`), so its import statement is a roster row. */
const FOR_OPENING: Files = {
  ...OPENING,
  "app/list.tsx":
    'import { For as Loop } from "solid-js";\n' +
    "export function List() {\n  return <ul><Loop each={[1]}>{(n) => <li>{n}</li>}</Loop></ul>;\n}\n",
};

const BARREL_API: Files = {
  "app/api.ts": API(""),
  "app/barrel.ts": 'export { getTodos } from "./api";\n',
  "app/main.ts":
    'import { query } from "@solidjs/router";\nimport { getTodos } from "./barrel";\n' +
    'export const todos = query(getTodos, "todos");\n',
  "app/other.tsx": OPENING["app/other.tsx"]!,
};

/** The edit each by-change case prepares first, from the same accepted revision. */
const OTHER_EDIT = {
  "app/other.tsx": "export function Other() {\n  return <aside><p>other!</p></aside>;\n}\n",
};

interface TransitionCase {
  readonly name: string;
  readonly opening?: Files;
  readonly changes: Readonly<Record<string, string | null>>;
  /**
   * Modules the declaration transition paired again: the changed ones, those whose file the roster
   * re-derived, and `app/other.tsx`, which is the accepted one again after the prime. Every other
   * module keeps its pairing from the prime.
   */
  readonly paired: number;
  /** Modules left with a key for the move and candidate passes. */
  readonly open: number;
  /**
   * Modules whose correspondence rows are read back from the prime: each carried module whose
   * roster part both preparations kept. `app/other.tsx` (the prime's edit) and each module the
   * roster re-derived get new parts, so they derive their rows again.
   */
  readonly carried: number;
}

const TRANSITION_CASES: readonly TransitionCase[] = [
  {
    name: "a body edit",
    changes: {
      "app/card.tsx": OPENING["app/card.tsx"]!.replace("<h1>", "<h2>").replace("</h1>", "</h2>"),
    },
    paired: 2,
    open: 0,
    carried: 1,
  },
  {
    name: "an export rename",
    changes: {
      "app/card.tsx": OPENING["app/card.tsx"]!.replace("function Card", "function Tile"),
      "app/main.tsx": OPENING["app/main.tsx"]!.replace("{ Card }", "{ Tile }").replace(
        "<Card ",
        "<Tile ",
      ),
    },
    paired: 3,
    open: 1,
    carried: 1,
  },
  {
    name: "an equal-content move between two edited modules beside an unchanged twin",
    opening: TWINS,
    changes: {
      "app/util.ts": 'export function label(): string {\n  return "a";\n}\n',
      "app/text.ts":
        TWINS["app/text.ts"]! + 'export function shout(): string {\n  return "hey";\n}\n',
    },
    paired: 3,
    open: 2,
    carried: 3,
  },
  {
    name: "a re-pointed import binding",
    opening: FOR_OPENING,
    changes: {
      "app/list.tsx": FOR_OPENING["app/list.tsx"]!.replace("{ For as Loop }", "{ Index as Loop }"),
    },
    paired: 2,
    open: 1,
    carried: 3,
  },
  {
    name: "a classification change behind a barrel",
    opening: BARREL_API,
    changes: { "app/api.ts": API('"use server";\n') },
    paired: 4,
    open: 0,
    carried: 0,
  },
  {
    name: "an added module",
    changes: { "app/extra.tsx": "export function Extra() {\n  return <nav />;\n}\n" },
    paired: 2,
    open: 1,
    carried: 3,
  },
  {
    name: "a removed module",
    changes: {
      "app/util.ts": null,
      "app/main.tsx": OPENING["app/main.tsx"]!.replace(
        'import { label } from "./util";\n',
        "",
      ).replaceAll("label()", '"a"'),
    },
    paired: 3,
    open: 1,
    carried: 1,
  },
];

/**
 * Warm = cold for the declaration transition paired by module (`declarationTransitionByModuleV1`):
 * a closed module keeps its own pairing, and the open modules pair together; and for the
 * correspondence by change, whose carried modules read their rows back from the prime. Each case
 * first prepares an edit of `app/other.tsx` from the same accepted revision, so every module the
 * case leaves alone is kept from that preparation, then compares the case's declaration rows and
 * candidates with the whole pairing of the same two sources by fresh module instances, and its
 * correspondence (id, rows, ambiguity) with the full match over that pairing.
 */
describe("the declaration transition paired by module", () => {
  it.each<TransitionCase>(TRANSITION_CASES)("$name", async (row) => {
    const { opening = OPENING, changes } = row;
    const prepared = await warm(opening, changes, [OTHER_EDIT]);
    expect(prepared.result, JSON.stringify(prepared.result)).toHaveProperty("rosterId");
    const cold = await freshColdTransition(
      opening,
      applied(opening, changes),
      prepared.head ?? { sessionId: SESSION, walEpoch: "wal", seq: 1 },
    );
    expect(prepared.declarations).toEqual(cold.declarations);
    expect(prepared.correspondence).toEqual(cold.correspondence);
    // Every module the case and the prime leave alone is read back.
    expect(prepared.counts["atlas.authored-site-correspondence.modules-carried"]).toBe(row.carried);
    expect(
      prepared.counts["atlas.authored-site-correspondence.by-change.fallbacks"],
    ).toBeUndefined();
    expect(prepared.counts["authoring.declaration-transition.by-change.fallbacks"]).toBeUndefined();
    expect(prepared.counts["authoring.declaration-transition.by-change.modules"]).toBe(row.paired);
    expect(prepared.counts["authoring.declaration-transition.by-change.open"] ?? 0).toBe(row.open);
  });
});

/**
 * Decision 2 of the successor-by-change design: a streamed entry's predecessor is its tip. The
 * final entry of a call that added a module derives from the entry before it, which already holds
 * that module, so its roster builds by change from the tip's (from the accepted revision it would
 * be whole: the module paths differ). Its roster and correspondence equal cold.
 */
describe("a streamed entry builds from its tip", () => {
  it("a final entry after an added module builds its roster by change", async () => {
    const extra = { "app/extra.tsx": "export function Extra() {\n  return <nav />;\n}\n" };
    const final = {
      ...extra,
      "app/card.tsx": OPENING["app/card.tsx"]!.replace("<h1>", "<h2>").replace("</h1>", "</h2>"),
    };
    const initial = await material(OPENING);
    const preparer = createColdProjectRevisionPreparer(provider(initial));
    const recovered = await preparer.recover(
      { kind: "accepted-revision", acceptedRevision: initial.accepted, derivationContext: context },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    const tip = await prepare(initial, preparer, extra);
    if (tip.attempt.kind !== "prepared") throw new Error(`tip ${tip.attempt.kind}`);
    const outcomes: DerivationBasisOutcomeV1[] = [];
    const { attempt, counts } = await prepare(initial, preparer, final, {
      prepared: tip.attempt.prepared,
      observe: (outcome) => outcomes.push(outcome),
    });
    expect(outcomes).toEqual(["extended"]);
    if (attempt.kind !== "prepared") throw new Error(`final ${attempt.kind}`);
    // The card, and the main module that imports it.
    expect(counts["authoring.authored-site-roster.by-change.modules"]).toBe(2);
    expect(counts["authoring.authored-site-roster.by-change.fallbacks"]).toBeUndefined();
    const sites = attempt.prepared.authoredSites!;
    const files = applied(OPENING, final);
    expect({
      rosterId: sites.nextRoster.rosterId,
      rows: JSON.stringify(sites.nextRoster.rows),
    }).toEqual(await freshCold(files, sites.nextRoster.head));
    const cold = await freshColdTransition(OPENING, files, sites.nextRoster.head);
    expect(correspondenceText(sites)).toEqual(cold.correspondence);
  });
});

/** The accepted revision a prepared successor becomes, with its correspondence. */
function accept(prepared: PreparedAttempt): ColdAcceptedMaterial {
  if (prepared.prepared.correspondence.kind !== "successor")
    throw new TypeError("expected a prepared successor");
  const facts = prepared.prepared.facts;
  const correspondence = prepared.prepared.correspondence.value;
  const head = correspondence.toHead;
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
  });
  return Object.freeze({
    accepted: acceptedProjectRevisionV3({
      revision: 3,
      admissionConfiguration: prepared.prepared.admissionConfiguration,
      acceptedRevisionId,
      head,
      sourceManifestId: facts.source.manifest.manifestId,
      projectAssetManifestId: facts.assets.manifest.manifestId,
      derivedManifestId: facts.normalized.manifest.manifestId,
      normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: prepared.prepared.derivationContextId,
      },
      admission: acceptedAdmissionProofV3({
        revision: 3,
        preparedRevisionId: id("prep3_b3:", `${SESSION}-prepared-${head.seq}`),
        assessment: {
          kind: "admission-assessment",
          admissionAssessmentId: id("aa2_b3:", `${SESSION}-assessment-${head.seq}`),
        },
      }),
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
      authoredSites: {
        rosterId: correspondence.nextRosterId,
        correspondenceId: correspondence.correspondenceId,
        lineageWitnessIds: [],
      },
    }),
    source: facts.source.source,
    assets: facts.assets.complete,
    normalized: facts.normalized,
    correspondence,
  });
}

type Prepared = Awaited<ReturnType<typeof prepare>>["attempt"];
type PreparedAttempt = Extract<Prepared, { readonly kind: "prepared" }>;

const endpointOf = (value: ColdAcceptedMaterial) =>
  Object.freeze({
    head: value.accepted.head,
    sourceManifestId: value.accepted.sourceManifestId,
    projectAssetManifestId: value.accepted.projectAssetManifestId,
    normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
    acceptedRevisionId: value.accepted.acceptedRevisionId,
  });

const sameHead = (
  left: ColdAcceptedMaterial["accepted"]["head"],
  right: ColdAcceptedMaterial["accepted"]["head"],
) =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

/**
 * A preparer over accepted revisions that advance: `commit` prepares `changes` from the current
 * accepted revision (`KARST_REUSE_ASSERT` off), accepts it and retains it, as the gate does.
 */
async function acceptedChain(opening: Files) {
  const initial = await material(opening);
  const materials = [initial];
  let current = initial;
  const preparer = createColdProjectRevisionPreparer({
    readCatalogRecords: () => new Map(),
    accepted: () => current.accepted,
    loadAccepted: async (selector) => {
      const head =
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
      const found = materials.find((row) => sameHead(row.accepted.head, head));
      return found === undefined ? { kind: "missing" } : { kind: "loaded", material: found };
    },
    loadAcceptedTransitionAuthority: async (selected) => {
      const found = materials.find((row) => sameHead(row.accepted.head, selected.head));
      if (found === undefined) return { kind: "missing" };
      const from =
        found.correspondence === undefined
          ? undefined
          : materials.find((row) => sameHead(row.accepted.head, found.correspondence!.fromHead));
      return {
        kind: "loaded",
        authority: {
          accepted: found.accepted,
          transition:
            from === undefined
              ? sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "opening",
                  from: null,
                  to: endpointOf(found),
                })
              : sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: "successor",
                  from: endpointOf(from),
                  to: endpointOf(found),
                  correspondenceId: found.correspondence!.correspondenceId,
                }),
        },
      };
    },
  });
  const recovered = await preparer.recover(
    { kind: "accepted-revision", acceptedRevision: initial.accepted, derivationContext: context },
    "accepted-facts-missing",
    new AbortController().signal,
  );
  if (recovered.kind !== "recovered") throw new Error(`accepted recovery ${recovered.kind}`);
  let files = opening;
  return {
    files: () => files,
    /** Prepare `changes` from the current accepted revision without accepting it. */
    prepare: (
      changes: Readonly<Record<string, string | null>>,
      basis?: DerivationBasisV1,
      reuseAssert?: "off" | "assert",
    ) => prepare(current, preparer, changes, basis, reuseAssert),
    async commit(changes: Readonly<Record<string, string | null>>) {
      const { attempt } = await prepare(current, preparer, changes);
      if (attempt.kind !== "prepared") throw new Error(`commit ${attempt.kind}`);
      const next = accept(attempt);
      materials.push(next);
      current = next;
      preparer.retainAccepted(attempt.prepared, next.accepted);
      files = applied(files, changes);
      return attempt;
    },
  };
}

/**
 * A module's pairing is memoized on its inputs (`ModulePairingInputsV1`), one WeakMap per input,
 * and holds only its rows, so no input of one edit keeps those of an earlier one alive.
 */
describe("the module pairing memo", () => {
  // Editing one module again and again frees its earlier files once no retained revision holds
  // them. Persistent indexes keep a successor's changes for up to 16 stacked views
  // (`persistentMap`), so the edits outnumber those.
  it("frees the files of a module edited again and again", async () => {
    const chain = await acceptedChain(OPENING);
    const files: WeakRef<object>[] = [];
    for (let edit = 0; edit < 24; edit += 1) {
      const attempt = await chain.commit({
        "app/card.tsx": OPENING["app/card.tsx"]!.replace("</h1>", `</h1><p>${edit}</p>`),
      });
      files.push(
        new WeakRef(
          attempt.prepared.facts.derived.files.find((file) => file.path === "app/card.tsx")!,
        ),
      );
    }
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    for (let turn = 0; turn < 4; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      gc();
    }
    expect(files.slice(0, 4).map((file) => file.deref() === undefined)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(files.at(-1)!.deref()).toBeDefined();
  });
});

/** The prepared declaration transition and correspondence as serialized values. */
function preparedTransition(attempt: Prepared) {
  if (attempt.kind !== "prepared") throw new Error(`prepared ${attempt.kind}`);
  const sites = attempt.prepared.authoredSites!;
  return {
    head: sites.nextRoster.head,
    declarations: {
      rows: JSON.stringify(sites.declarations),
      candidates: JSON.stringify(sites.declarationCandidates),
    },
    correspondence: correspondenceText(sites),
  };
}

const CARD_EDIT = (level: number) => ({
  "app/card.tsx": OPENING["app/card.tsx"]!.replace("<h1>", `<h${level}>`).replace(
    "</h1>",
    `</h${level}>`,
  ),
});
const UTIL_EDIT = { "app/util.ts": 'export function label(): string {\n  return "b";\n}\n' };

/**
 * Warm = cold across accepted revisions. A module edited in one revision and left alone in the next
 * keeps its successor inventory, file and roster part, so its pairing in the next differs from the
 * one before only through the previous side: a key without that side (`left`, `previousFile`,
 * `previousRows`) reuses the earlier pairing (the edit's) for the unchanged module, and this case
 * fails. No reachable state changes one of the three alone (a retained inventory is its file's,
 * and a roster part changes with the files), so leaving out one is caught where it is written: the
 * key is every field of `ModulePairingInputsV1`, checked at compile time.
 */
describe("the declaration transition across accepted revisions", () => {
  it("a module edited, accepted, then left alone pairs with itself", async () => {
    const chain = await acceptedChain(OPENING);
    await chain.commit(CARD_EDIT(2));
    const before = chain.files();
    const { attempt, counts } = await chain.prepare(UTIL_EDIT);
    const warm = preparedTransition(attempt);
    const cold = await freshColdTransition(before, applied(before, UTIL_EDIT), warm.head);
    expect(warm.declarations).toEqual(cold.declarations);
    expect(warm.correspondence).toEqual(cold.correspondence);
    expect(counts["authoring.declaration-transition.by-change.fallbacks"]).toBeUndefined();
  });

  // A classification change behind a barrel changes the NF of `app/main.ts` (its query's
  // declaration id) while its source stays the same. The retained inventory of the accepted
  // revision must be that NF's: the whole pairing reads it (with `KARST_REUSE_ASSERT`, beside the
  // pairing by module, which reads each file's own inventory).
  it.each(["off", "assert"] as const)(
    "a classification change behind a barrel, accepted, then an unrelated edit (assert %s)",
    async (reuseAssert) => {
      const chain = await acceptedChain(BARREL_API);
      await chain.commit({ "app/api.ts": API('"use server";\n') });
      const before = chain.files();
      const { attempt } = await chain.prepare(OTHER_EDIT, undefined, reuseAssert);
      const warm = preparedTransition(attempt);
      const cold = await freshColdTransition(before, applied(before, OTHER_EDIT), warm.head);
      expect(warm.declarations).toEqual(cold.declarations);
      expect(warm.correspondence).toEqual(cold.correspondence);
    },
  );
});

/** Three streamed entries, each from its tip: every one equals cold from the accepted revision. */
describe("a streamed call of three entries", () => {
  it("each entry builds from the one before it", async () => {
    const extra = { "app/extra.tsx": "export function Extra() {\n  return <nav />;\n}\n" };
    const entries = [
      extra,
      { ...extra, ...CARD_EDIT(2) },
      { ...extra, ...CARD_EDIT(2), ...UTIL_EDIT },
    ];
    const chain = await acceptedChain(OPENING);
    let tip: PreparedAttempt | undefined;
    for (const [at, changes] of entries.entries()) {
      const outcomes: DerivationBasisOutcomeV1[] = [];
      const { attempt } = await chain.prepare(
        changes,
        tip === undefined
          ? undefined
          : { prepared: tip.prepared, observe: (outcome) => outcomes.push(outcome) },
      );
      if (attempt.kind !== "prepared") throw new Error(`entry ${at} ${attempt.kind}`);
      if (tip !== undefined) expect(outcomes).toEqual(["extended"]);
      const warm = preparedTransition(attempt);
      const files = applied(OPENING, changes);
      const cold = await freshColdTransition(OPENING, files, warm.head);
      expect(warm.declarations).toEqual(cold.declarations);
      expect(warm.correspondence).toEqual(cold.correspondence);
      const sites = attempt.prepared.authoredSites!;
      expect({
        rosterId: sites.nextRoster.rosterId,
        rows: JSON.stringify(sites.nextRoster.rows),
      }).toEqual(await freshCold(files, sites.nextRoster.head));
      tip = attempt;
    }
  });
});
