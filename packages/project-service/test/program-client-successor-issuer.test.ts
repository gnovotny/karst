import { describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { decodeNfSuccessorV1, programClientDefaultEntryIdOf } from "@karst/nf-core";
import { asReleaseImageId, type ReleaseImageId } from "@karst/atlas";

import {
  issueProgramClientSuccessor,
  type ProgramClientSuccessorIssuePorts,
} from "../src/program-client-successor-issuer.js";
import {
  assembleProgram,
  type ProgramAssemblyPorts,
  type ProgramMaterialV1,
} from "../src/program-assembly.js";
import { programSourceIdV1 } from "../src/program-basis.js";
import { assemblingBasisPort } from "./helpers/program-basis-port.js";

// The client NF record is issued against the client image a browser runs, from the
// accepted source that image was delivered from, as one successor message.

const selector = (digit: string): AcceptedProjectRevisionSelectorV2 =>
  Object.freeze({
    acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
  }) as AcceptedProjectRevisionSelectorV2;

const SAVED_AT = selector("a");
const IMAGE_AT = selector("b");
const IMAGE = asReleaseImageId(`b3:${"1".repeat(32)}`);
const REVISION = `mpr1_b3:${"c".repeat(32)}` as const;
const ACTIVATION = "0f8fad5b-d9cb-469f-a165-70867728950e";

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  "src/state.ts": `import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(0);\n`,
  "src/limits.ts": `export const LIMIT = 3;\n`,
});

const MAIN = "karst-programs/demo/Main.tsx";
const PANEL = `import { Row } from "../../src/Row";
import { count } from "../../src/state";
import { LIMIT } from "../../src/limits";
export async function save(value: number) { "use server"; return value * LIMIT; }
export function Panel() { return <button onClick={() => save(count())}><Row label="saved" /></button>; }
`;

const encoder = new TextEncoder();

interface Occurrence {
  readonly app: Readonly<Record<string, string>>;
  /** The delivered client artifact; null for an occurrence without a delivery. */
  readonly image: ReleaseImageId | null;
}

function history(occurrences: ReadonlyMap<string, Occurrence>): ProgramAssemblyPorts["history"] {
  return {
    loadAcceptedRevision: async (at) => {
      const occurrence = occurrences.get(at.acceptedRevisionId)!;
      return {
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: Object.entries(occurrence.app).map(([path, source]) => ({
              path,
              kind: "module" as const,
              bytes: encoder.encode(source),
            })),
          },
          ...(occurrence.image === null
            ? {}
            : { deliveryIntent: { clientArtifactId: occurrence.image } }),
        },
        work: {},
      } as never;
    },
  };
}

async function saved(source: string = PANEL): Promise<ProgramMaterialV1> {
  const result = await assembleProgram(
    { programId: "demo", files: [{ path: MAIN, source }], selector: SAVED_AT },
    {
      records: {
        program: { readCatalogRecords: async () => new Map() },
        project: { readCatalogRecords: () => new Map() },
      },
      history: history(new Map([[SAVED_AT.acceptedRevisionId, { app: APP, image: null }]])),
      dependencies: { dependsOn: () => false },
      servedServerModules: async () => new Set(["src/limits.js"]),
    },
  );
  if (!result.ok)
    throw new Error(`assembly refused: ${JSON.stringify(result.diagnostics, null, 2)}`);
  return result.material;
}

const assemblyPorts = {
  records: {
    program: { readCatalogRecords: async () => new Map() },
    project: { readCatalogRecords: () => new Map() },
  },
  dependencies: { dependsOn: () => false },
  servedServerModules: async () => new Set(["src/limits.js"]),
};

function issuePorts(
  ids: readonly string[] = [ACTIVATION],
  bases = assemblingBasisPort(assemblyPorts),
): ProgramClientSuccessorIssuePorts {
  const queue = [...ids];
  return { bases, newActivationId: () => queue.shift()! };
}

/** The image's occurrence as history loads it. */
const occurrenceOf = (occurrence: Occurrence) =>
  history(new Map([[IMAGE_AT.acceptedRevisionId, occurrence]])).loadAcceptedRevision(IMAGE_AT);

async function issue(occurrence: Occurrence) {
  return issueProgramClientSuccessor(
    {
      revision: { revisionId: REVISION, baseRevisionId: null, material: await saved() },
      occurrence: await occurrenceOf(occurrence),
    },
    issuePorts(),
  );
}

/** A fresh mount's message: every unit, no basis. */
const opened = (result: { successor(request: { readonly basis: null }): Uint8Array }) =>
  decodeNfSuccessorV1(result.successor({ basis: null }), { verify: "stored" });

describe("Program client issuance", () => {
  it("links the saved client projection against the named client image", async () => {
    const material = await saved();
    const later = { ...APP, "src/extra.ts": `export const EXTRA = 1;\n` };
    const result = await issueProgramClientSuccessor(
      {
        revision: { revisionId: REVISION, baseRevisionId: null, material },
        occurrence: await occurrenceOf({ app: later, image: IMAGE }),
      },
      issuePorts(),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    const message = opened(result);
    expect(message).toMatchObject({
      projection: "client",
      basis: null,
      correspondence: null,
      binding: {
        kind: "program-client",
        programRevisionId: REVISION,
        predecessorProgramRevisionId: null,
        clientReleaseImageId: IMAGE,
        acceptedSelector: IMAGE_AT,
        activationId: ACTIVATION,
        querySources: [],
      },
    });
    const record = message.record.value;
    expect(record).toMatchObject({
      projection: "client",
      linkingAbi: "nf-declaration-grain/2",
      profile: { sourceOwner: "program" },
      units: [{ path: MAIN }],
    });
    // The units carry the revision's authored-site rows and the record names their roster.
    expect(record.siteRosterId).toMatch(/^b3:[0-9a-f]+$/u);
    // The external rows target the application declarations; the server-side `LIMIT` link is not the client's.
    expect(
      record.externalTargets.map((row) => [
        row.slot,
        row.targetModulePath,
        row.exportName,
        row.callAbi,
      ]),
    ).toEqual([
      [`external:${MAIN}#Row`, "src/Row.tsx", "Row", "linked-call/1"],
      [`external:${MAIN}#count`, "src/state.ts", "count", "live-value/1"],
    ]);
    const [unit] = message.units;
    expect(
      unit!.unit.bindings.filter((row) => row.kind === "external-export").map((row) => row.local),
    ).toEqual(["Row", "count"]);
    expect(
      unit!.unit.crossHost.map((row) => ({ localSlot: row.localSlot, entryId: row.entryId })),
    ).toEqual(
      material.crossHostLinks.map((row) => ({ localSlot: row.localSlot, entryId: row.entryId })),
    );
    // The exported component is the client entry; the named export is not a default.
    expect(record.entries).toEqual([
      {
        entryId: `client:${MAIN}#Panel`,
        modulePath: MAIN,
        exportName: "Panel",
        callAbi: "linked-call/1",
      },
    ]);
  });

  it("issues a program with an inline server site behind its reserved cross-host row", async () => {
    const material = await saved(`import { LIMIT } from "../../src/limits";
export function Panel(props: { value: number }) {
  return <button onClick={() => (async (value: number) => { "use server"; return value * LIMIT; })(props.value)}>save</button>;
}
`);
    const result = await issueProgramClientSuccessor(
      {
        revision: { revisionId: REVISION, baseRevisionId: null, material },
        occurrence: await occurrenceOf({ app: APP, image: IMAGE }),
      },
      issuePorts(),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    const [unit] = opened(result).units;
    const [link] = unit!.unit.crossHost;
    expect(link).toMatchObject({
      localName: expect.stringMatching(/^\$karstInline_[0-9a-f]{32}$/u),
      entryId: material.serverEntries[0]!.entryId,
      call: { kind: "program" },
    });
    expect(unit!.unit.environment).toEqual([]);
  });

  it("carries the defaultExport flag in the unit; the message names no default entry", async () => {
    const material = await saved(
      PANEL.replace("export function Panel", "export default function Panel") +
        "export function Badge() { return <i>badge</i>; }\n",
    );
    const result = await issueProgramClientSuccessor(
      {
        revision: { revisionId: REVISION, baseRevisionId: null, material },
        occurrence: await occurrenceOf({ app: APP, image: IMAGE }),
      },
      issuePorts(),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    const message = opened(result);
    expect(Object.keys(message.binding)).not.toContain("defaultEntryId");
    expect(message.record.value.entries.map((entry) => entry.entryId)).toEqual([
      `client:${MAIN}#Badge`,
      `client:${MAIN}#Panel`,
    ]);
    expect(result.record.record.entries).toEqual(message.record.value.entries);
    expect(
      programClientDefaultEntryIdOf({
        modules: [
          {
            path: MAIN,
            body: message.units[0]!.node.children.filter((node) => node.defaultExport === true),
          },
        ],
        entries: message.record.value.entries.map((entry) => ({
          entryId: entry.entryId,
          target: { modulePath: entry.modulePath, localName: entry.exportName },
          callAbi: entry.callAbi,
        })),
      } as never),
    ).toBe(`client:${MAIN}#Panel`);
  });

  it("refuses when the image source no longer declares a roster export", async () => {
    const { "src/Row.tsx": _removed, ...withoutRow } = APP;
    const result = await issue({
      app: { ...withoutRow, "src/Row.tsx": `export const Other = 1;\n` },
      image: IMAGE,
    });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics[0]).toMatchObject({
      code: "KST_PROGRAM_CLIENT_ROSTER_STALE",
      fault: "user",
      repair: {
        id: "readmit-program",
        params: {
          reason: "roster-unresolved",
          importingModulePath: MAIN,
          localName: "Row",
          module: "src/Row.tsx",
          export: "Row",
        },
      },
    });
  });

  it("moves to a new image with unchanged imported exports by rewriting only its external-target rows", async () => {
    const material = await saved();
    const NEXT_AT = selector("e");
    const NEXT = asReleaseImageId(`b3:${"3".repeat(32)}`);
    // The new image changes application modules the program does not import, and a body it does.
    const nextApp = {
      ...APP,
      "src/extra.ts": `export const EXTRA = 1;\n`,
      "src/Row.tsx": `export function Row(props: { label: string }) { return <li class="row">{props.label}</li>; }\n`,
    };
    const bases = assemblingBasisPort(assemblyPorts);
    const occurrences = new Map([
      [IMAGE_AT.acceptedRevisionId, { app: APP, image: IMAGE }],
      [NEXT_AT.acceptedRevisionId, { app: nextApp, image: NEXT }],
    ]);
    const ports: ProgramClientSuccessorIssuePorts = { bases, newActivationId: () => ACTIVATION };
    const revision = { revisionId: REVISION, baseRevisionId: null, material };
    const first = await issueProgramClientSuccessor(
      { revision, occurrence: await history(occurrences).loadAcceptedRevision(IMAGE_AT) },
      ports,
    );
    const moved = await issueProgramClientSuccessor(
      { revision, occurrence: await history(occurrences).loadAcceptedRevision(NEXT_AT) },
      ports,
    );
    if (!first.ok || !moved.ok) throw new Error("issuance refused");
    const before = first.record.record;
    const after = moved.record.record;
    expect(moved.record.id).not.toBe(first.record.id);
    // Every unit is reused; the external-target table names the new image, row for row.
    expect(after.units).toEqual(before.units);
    expect(after.externalTargets).toEqual(
      before.externalTargets.map((row) => ({
        ...row,
        target: { ...row.target, releaseImageId: NEXT },
      })),
    );
    // The rest of the record is the saved record's; the source roster names the program's source at the new occurrence.
    const rest = ({ externalTargets: _targets, siteRosterId: _roster, ...value }: typeof before) =>
      value;
    expect(rest(after)).toEqual(rest(before));
    expect(after.siteRosterId).not.toBeNull();
    // A mount on the previous image's record receives zero units.
    const update = decodeNfSuccessorV1(moved.successor({ basis: first.record }), {
      verify: "stored",
    });
    expect(update.basis).toBe(first.record.id);
    expect(update.units).toEqual([]);
  });

  it("refuses when a roster export re-derives with another call ABI", async () => {
    const result = await issue({
      app: { ...APP, "src/state.ts": `export function count() { return 0; }\n` },
      image: IMAGE,
    });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_ROSTER_STALE",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "roster-changed", localName: "count" }),
        }),
      }),
    ]);
  });

  it("refuses an occurrence that delivered no client image", async () => {
    const result = await issue({ app: APP, image: null });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_IMAGE_MISSING",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            reason: "image-unavailable",
            acceptedRevisionId: IMAGE_AT.acceptedRevisionId,
            acceptedRecordId: IMAGE_AT.acceptedRecordId,
          },
        },
      }),
    ]);
  });
});

describe("catalog successor evidence", () => {
  it("carries catalog resets only for the persisted exact predecessor and delivered source image", async () => {
    const material = await saved();
    // The predecessor's own record: a host running the target itself takes the identity step
    // (`interpretedCorrespondenceV1`), which carries no transition evidence.
    const baseline = await issueProgramClientSuccessor(
      {
        revision: {
          revisionId: REVISION,
          baseRevisionId: null,
          material: await saved(PANEL.replace(`label="saved"`, `label="draft"`)),
        },
        occurrence: await occurrenceOf({ app: APP, image: IMAGE }),
      },
      issuePorts(),
    );
    if (!baseline.ok) throw new Error("baseline issuance refused");
    // The source the issuer binds the revision's roster to (the program's source at the delivered occurrence).
    const loaded = await history(
      new Map([[IMAGE_AT.acceptedRevisionId, { app: APP, image: IMAGE }]]),
    ).loadAcceptedRevision(IMAGE_AT);
    const at = await assemblingBasisPort(assemblyPorts).programBasisAt({
      revision: { revisionId: REVISION, material },
      occurrence: loaded as never,
    });
    if (!at.ok) throw new Error(JSON.stringify(at.diagnostics));
    const sourceId = programSourceIdV1(at.basis);
    const predecessor = `mpr1_b3:${"d".repeat(32)}` as const;
    const previousSourceId = `b3:${"e".repeat(32)}` as const;
    const site = { modulePath: MAIN, occurrence: [0], kind: "component" as const };
    const relation = {
      previousSourceId,
      nextSourceId: sourceId,
      catalogPairs: [],
      catalogResets: { previous: [site], next: [site] },
    };
    const withEvidence = {
      ...material,
      catalogEvidence: { version: 1 as const, previousRevisionId: predecessor, relation },
    };
    // The mount runs the predecessor's record (only its revision and id are read).
    const basis = { ...baseline.record, revisionId: predecessor };
    for (const [baseRevisionId, nextSourceId, carries] of [
      [predecessor, relation.nextSourceId, "catalog"],
      [REVISION, relation.nextSourceId, "none"],
      [predecessor, `b3:${"f".repeat(32)}` as const, "pins"],
    ] as const) {
      const result = await issueProgramClientSuccessor(
        {
          revision: {
            revisionId: REVISION,
            baseRevisionId,
            material: {
              ...withEvidence,
              catalogEvidence: {
                ...withEvidence.catalogEvidence,
                relation: { ...relation, nextSourceId },
              },
            },
          },
          occurrence: await occurrenceOf({ app: APP, image: IMAGE }),
        },
        issuePorts(),
      );
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(result.record.id).not.toBe(basis.id);
      const { correspondence } = decodeNfSuccessorV1(result.successor({ basis }), {
        verify: "stored",
      });
      const accepted = { previous: basis.id, next: result.record.id, step: "accepted", breaks: [] };
      expect(correspondence).toEqual(
        carries === "none"
          ? null
          : carries === "pins"
            ? accepted
            : {
                ...accepted,
                catalogPairs: relation.catalogPairs,
                catalogResets: relation.catalogResets,
              },
      );
    }
  });
});

// The same issuance as one successor message per mount basis.
describe("Program client successor message", () => {
  const EXTRA = "karst-programs/demo/Extra.tsx";
  const extra = `export function Extra() { return <em>extra</em>; }\n`;
  const BASE = `mpr1_b3:${"d".repeat(32)}` as const;

  async function savedWith(panel: string): Promise<ProgramMaterialV1> {
    const result = await assembleProgram(
      {
        programId: "demo",
        files: [
          { path: MAIN, source: panel },
          { path: EXTRA, source: extra },
        ],
        selector: SAVED_AT,
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: history(new Map([[SAVED_AT.acceptedRevisionId, { app: APP, image: null }]])),
        dependencies: { dependsOn: () => false },
        servedServerModules: async () => new Set(["src/limits.js"]),
      },
    );
    if (!result.ok)
      throw new Error(`assembly refused: ${JSON.stringify(result.diagnostics, null, 2)}`);
    return result.material;
  }

  async function issued(
    material: ProgramMaterialV1,
    revisionId: `mpr1_b3:${string}`,
    baseRevisionId: `mpr1_b3:${string}` | null,
    activationId = ACTIVATION,
  ) {
    const result = await issueProgramClientSuccessor(
      {
        revision: { revisionId, baseRevisionId, material },
        occurrence: await occurrenceOf({ app: APP, image: IMAGE }),
      },
      issuePorts([activationId]),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    return result;
  }

  const unitOf = (
    record: { readonly units: readonly { readonly path: string; readonly unitId: string }[] },
    path: string,
  ) => record.units.find((row) => row.path === path)!.unitId;

  it("carries every unit for a new mount and keeps the activation id outside the units", async () => {
    const material = await savedWith(PANEL);
    const first = await issued(material, BASE, null);
    const decoded = decodeNfSuccessorV1(first.successor({ basis: null }), {
      verify: "stored",
    });
    expect(decoded).toMatchObject({
      projection: "client",
      basis: null,
      correspondence: null,
      record: { id: first.record.id },
      binding: {
        kind: "program-client",
        programRevisionId: BASE,
        predecessorProgramRevisionId: null,
        clientReleaseImageId: IMAGE,
        acceptedSelector: IMAGE_AT,
        activationId: ACTIVATION,
      },
    });
    expect(decoded.units.map((unit) => unit.unit.path).sort()).toEqual([EXTRA, MAIN]);
    // Another browser's activation shares the record and every unit byte.
    const other = await issued(material, BASE, null, "1b4e28ba-2fa1-41d2-883f-0016d3cca427");
    expect(other.record.id).toBe(first.record.id);
    const second = decodeNfSuccessorV1(other.successor({ basis: null }), {
      verify: "stored",
    });
    expect(second.units.map((unit) => unit.id)).toEqual(decoded.units.map((unit) => unit.id));
    expect(second.binding).toMatchObject({ activationId: "1b4e28ba-2fa1-41d2-883f-0016d3cca427" });
    // Class candidates read from the units equal the saved material's.
    expect(
      (await issued({ ...material, styleCandidates: undefined }, BASE, null)).styleCandidates,
    ).toEqual(material.styleCandidates);
  });

  it("re-sends only changed units and states evidence only against the authoring predecessor", async () => {
    const base = await issued(await savedWith(PANEL), BASE, null);
    const next = await issued(
      await savedWith(PANEL.replace('label="saved"', 'label="edited"')),
      REVISION,
      BASE,
    );
    expect(unitOf(next.record.record, EXTRA)).toBe(unitOf(base.record.record, EXTRA));
    expect(unitOf(next.record.record, MAIN)).not.toBe(unitOf(base.record.record, MAIN));

    const following = decodeNfSuccessorV1(next.successor({ basis: base.record }), {
      verify: "stored",
    });
    expect(following.basis).toBe(base.record.id);
    expect(following.units.map((unit) => unit.unit.path)).toEqual([MAIN]);
    expect(following.correspondence).toEqual({
      previous: base.record.id,
      next: next.record.id,
      step: "accepted",
      breaks: [],
    });

    // A streamed candidate states the candidate step and its stream position.
    const streamed = decodeNfSuccessorV1(
      next.successor({ basis: base.record, stream: { streamId: "s1", seq: 3 } }),
      { verify: "stored" },
    );
    expect(streamed.correspondence).toMatchObject({ step: "candidate" });
    expect(streamed.binding).toMatchObject({ stream: { streamId: "s1", seq: 3 } });

    // A mount on another revision gets the units it lacks and the coded reset (no evidence).
    const elsewhere = decodeNfSuccessorV1(
      next.successor({ basis: { ...base.record, revisionId: REVISION } }),
      { verify: "stored" },
    );
    expect(elsewhere.correspondence).toBeNull();
    expect(elsewhere.units.map((unit) => unit.unit.path)).toEqual([MAIN]);
  });
});
