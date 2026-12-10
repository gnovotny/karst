/**
 * Interpreted successor issuer: a message carries only the
 * units the host's basis lacks, evidence only when that basis is the authoring predecessor, and
 * the retained canonical bytes as they are. A basis the issuer cannot find sends every unit.
 */
import { describe, expect, it, vi } from "vitest";

import { prepareApplicationClient } from "@karst/client-compiler/session-compile";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  nfUnitBytesV1,
  NfUnitError,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { asReleaseImageId, clientDataUrl } from "@karst/atlas";

import {
  createIssuedRecordRetentionV1,
  issuedRecordOfPreparedV1,
  issueInterpretedSuccessorV1,
  publishedIssuedRecordV1,
  type IssuedRecordV1,
  type InterpretedTransitionV1,
} from "../src/interpreted-successor-issuer.js";
import {
  createIssuedRecordMirrorV1,
  createIssuedRecordReceiverV1,
  createIssuedRecordSenderV1,
  createPostedIssuedRecordRetentionV1,
} from "../src/publication-crossing.js";
import type { BoundProjectPublication, ProjectPublishedFile } from "../src/publication-store.js";

/** `wrong`: applying a unit delta yields another unit, as a delta defect would. */
const deltaFault = vi.hoisted(() => ({ wrong: false }));
vi.mock("@karst/nf-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-core")>();
  return {
    ...actual,
    applyNfUnitDeltaV1: (...args: Parameters<typeof actual.applyNfUnitDeltaV1>) => {
      const applied = actual.applyNfUnitDeltaV1(...args);
      return deltaFault.wrong
        ? { ...applied, unit: { ...applied.unit, moduleId: `${applied.unit.moduleId}?wrong` } }
        : applied;
    },
  };
});

/** The work counts `run` reports. */
function countedWork(run: () => void): Map<string, number> {
  const counts = new Map<string, number>();
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = holder.__karstWorkSinkV1;
  holder.__karstWorkSinkV1 = {
    count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    run();
  } finally {
    holder.__karstWorkSinkV1 = previous;
  }
  return counts;
}

const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const MAIN =
  'import { View } from "./view";\nexport default function App() { return <main><View /></main>; }\n';
const view = (label: string) => `export function View() { return <p>${label}</p>; }\n`;
const RELEASE = Object.freeze({ projectId: "p", versionId: "v" });
const BINDING = Object.freeze({ kind: "release" as const, revision: RELEASE });
const PROGRAM = Object.freeze({
  kind: "program-client" as const,
  programRevisionId: `mpr1_b3:${"c".repeat(32)}` as const,
  predecessorProgramRevisionId: null,
  clientReleaseImageId: asReleaseImageId(`b3:${"1".repeat(32)}`),
  acceptedSelector: {
    acceptedRevisionId: `apr2_b3:${"d".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` as const,
  },
  activationId: "0b8e7c52-5b9a-4b6e-9a5e-0d1c2e3f4a5b",
  querySources: [],
});
const NO_PINS: Pick<InterpretedTransitionV1, "breaks"> = Object.freeze({ breaks: [] });

async function preparedFor(label: string): Promise<PreparedNfRecord> {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: MAIN },
      { path: "app/view.tsx", source: view(label) },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const prepared = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: "app/main.tsx#App",
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
  });
  if (prepared === undefined) throw new Error("no client NF record");
  return prepared;
}

async function issuedRecordFor(label: string): Promise<IssuedRecordV1> {
  return issuedRecordOfPreparedV1(await preparedFor(label));
}

/** The decoded unit a page running `prepared` holds, by unit id. */
const heldUnit = (prepared: PreparedNfRecord) => (id: string) =>
  [...prepared.units.values()].find((unit) => unit.id === id);

const unitOf = (target: IssuedRecordV1, path: string) =>
  target.roster.units.find((row) => row.path === path)!.unitId;
const basisOf = (target: IssuedRecordV1) => ({ id: target.id, roster: target.roster });
/** The decoded record an issued record's bytes hold. */
const recordOf = (target: IssuedRecordV1) =>
  decodeNfRecordV1(target.recordBytes, { verify: "stored" }, (id) => target.recordParts.get(id)!);
/** The record a page running `basis` holds, for an application message's record delta. */
const held = (basis: IssuedRecordV1) => (id: string) =>
  id === basis.id ? recordOf(basis) : undefined;

/** A publication holding `issuedRecords`' records and units at their client data URLs. */
function publication(
  issuedRecords: readonly IssuedRecordV1[],
  corrupt?: string,
): BoundProjectPublication {
  const decoder = new TextDecoder();
  const files = new Map<string, ProjectPublishedFile>();
  const add = (id: string, bytes: Uint8Array) =>
    files.set(
      id,
      Object.freeze({
        storageKey: clientDataUrl(id).slice(1),
        servedPath: clientDataUrl(id),
        role: "client-data",
        encoding: "utf8",
        content:
          id === corrupt ? decoder.decode(bytes).replace("app/", "app/ ") : decoder.decode(bytes),
        digest: id,
      }) as ProjectPublishedFile,
    );
  for (const target of issuedRecords) {
    add(target.id, target.recordBytes);
    for (const [id, bytes] of target.recordParts) add(id, bytes);
    for (const row of target.roster.units) add(row.unitId, target.units.get(row.unitId)!);
  }
  return {
    receipt: {},
    checkpoint: {},
    material: { files: [...files.values()] },
  } as unknown as BoundProjectPublication;
}

describe("interpreted successor issuance", () => {
  it("crosses to serving as the units and parts the last posted record lacks, or as its id", async () => {
    const saved = await issuedRecordFor("one");
    const next = await issuedRecordFor("two");
    const sender = createIssuedRecordSenderV1();
    const receiver = createIssuedRecordReceiverV1();
    /** What issuing reads of a record, as comparable data. */
    const readable = (issued: IssuedRecordV1) => ({
      ...issued,
      units: new Map(issued.roster.units.map(({ unitId }) => [unitId, issued.units.get(unitId)])),
    });
    const first = receiver.receive(structuredClone(sender.post(saved)));
    expect(readable(first)).toEqual(readable(saved));
    const posted = sender.post(next);
    // Only the changed module's unit crosses; the kept one is the last record's.
    expect("units" in posted && [...posted.units.keys()]).toEqual([unitOf(next, "app/view.tsx")]);
    const second = receiver.receive(structuredClone(posted));
    expect(readable(second)).toEqual(readable(next));
    // Warm = cold: a fresh serving side given the whole record holds the same one.
    const cold = createIssuedRecordReceiverV1().receive(
      structuredClone(createIssuedRecordSenderV1().post(next)),
    );
    expect(readable(cold)).toEqual(readable(second));
    // The same record again crosses as its id, and issues the same message.
    expect(sender.post(next)).toEqual({ id: next.id });
    expect(receiver.receive({ id: next.id })).toBe(second);
    const message = (target: IssuedRecordV1) =>
      issueInterpretedSuccessorV1({ target, basis: basisOf(saved), binding: BINDING }).bytes;
    expect(message(second)).toEqual(message(next));
    // An id serving does not hold is refused.
    expect(() => createIssuedRecordReceiverV1().receive({ id: next.id })).toThrow(
      expect.objectContaining({ code: "KST_PUBLICATION_HELD" }),
    );
  });

  it("holds in serving's copy what authoring retains, equal to a cold rebuild after each edit", async () => {
    // Labels repeat, so a record id returns while held and after its release.
    const labels = ["one", "two", "three", "two", "four", "one", "five"];
    const prepared = await Promise.all(labels.map((label) => preparedFor(label)));
    const readable = (issued: IssuedRecordV1 | undefined) =>
      issued === undefined
        ? undefined
        : {
            ...issued,
            units: new Map(
              issued.roster.units.map(({ unitId }) => [unitId, issued.units.get(unitId)]),
            ),
          };
    const copy = (
      retention: ReturnType<typeof createIssuedRecordMirrorV1>["retention"],
      ids: readonly string[],
    ) =>
      ids.map((id) => ({ record: readable(retention.record(id)), at: retention.transition(id) }));
    // Serving hears each event as a message: cloned, in post order. At `refuseAt` it refuses the
    // record (a part it does not hold), and authoring resets, as the runtime answers G2.
    const refuseAt = 4;
    let refuse = false;
    const warm = createIssuedRecordMirrorV1();
    const authoring = createPostedIssuedRecordRetentionV1((event) => {
      const crossed = structuredClone(event);
      try {
        warm.apply(
          refuse && crossed.kind === "issued-record" && "roster" in crossed.record
            ? {
                ...crossed,
                record: {
                  ...crossed.record,
                  recordPartIds: [...crossed.record.recordPartIds, `b3:${"f".repeat(32)}`],
                },
              }
            : crossed,
        );
      } catch {
        authoring.reset();
      }
    });
    const ids: string[] = [];
    const leases: (() => void)[] = [];
    let previous: PreparedNfRecord | undefined;
    for (const [index, next] of prepared.entries()) {
      const issued = issuedRecordOfPreparedV1(next, previous);
      const transition =
        previous === undefined
          ? undefined
          : { predecessor: previous.id, step: "accepted" as const, ...NO_PINS };
      refuse = index === refuseAt;
      leases.push(authoring.retain(issued, transition));
      refuse = false;
      if (index === refuseAt) {
        // Serving lacks the refused record; its next lease crosses whole, and serving holds it.
        expect(warm.retention.record(issued.id)).toBeUndefined();
        leases.push(authoring.retain(issued, { ...transition!, breaks: [] }));
        expect(readable(warm.retention.record(issued.id))).toEqual(readable(issued));
      }
      // A second lease that replaces the transition into a held record, as a redelivery's.
      if (index === 2) leases.push(authoring.retain(issued, { ...transition!, breaks: [] }));
      // The materializer's window: older leases go.
      while (leases.length > 3) leases.shift()!();
      if (!ids.includes(issued.id)) ids.push(issued.id);
      previous = next;
      const held = ids.filter((id) => authoring.record(id) !== undefined);
      expect(warm.retention.size).toBe(authoring.size);
      expect(copy(warm.retention, ids)).toEqual(copy(authoring, ids));
      // Cold: a fresh serving side given only the records held now, each crossing whole.
      const cold = createIssuedRecordMirrorV1();
      const rebuilt = createPostedIssuedRecordRetentionV1((event) =>
        cold.apply(structuredClone(event)),
      );
      for (const id of held) rebuilt.retain(authoring.record(id)!, authoring.transition(id));
      expect(copy(cold.retention, ids)).toEqual(copy(warm.retention, ids));
    }
    // Every lease released: serving holds nothing.
    for (const release of leases.splice(0)) release();
    expect(warm.retention.size).toBe(0);
  });

  it("sends the whole record when `commit` or `attachmentHooks` changes", async () => {
    // A record delta carries neither field, so it would rebuild another record than the target.
    const previous = await preparedFor("one");
    const next = await preparedFor("two");
    expect(issuedRecordOfPreparedV1(next, previous).recordDelta?.basis).toBe(previous.id);
    const changed: readonly Partial<PreparedNfRecord["record"]>[] = [
      { commit: "autocommit" },
      { attachmentHooks: true },
    ];
    for (const fields of changed) {
      const target = { ...next, record: { ...next.record, ...fields } };
      expect(issuedRecordOfPreparedV1(target, previous)).not.toHaveProperty("recordDelta");
      // Dropping the field again is a change too.
      const basis = { ...previous, record: { ...previous.record, ...fields } };
      expect(issuedRecordOfPreparedV1(next, basis)).not.toHaveProperty("recordDelta");
    }
  });

  it("sends only the units the basis lacks, from the retained bytes", async () => {
    const savedPrepared = await preparedFor("one");
    const saved = issuedRecordOfPreparedV1(savedPrepared);
    // Built after `saved`, so it carries its record delta against `saved` (its unit deltas are
    // left out here: the unit travels as its retained bytes).
    const { unitDeltas: _unitDeltas, ...next } = issuedRecordOfPreparedV1(
      await preparedFor("two"),
      savedPrepared,
    );
    expect(next.recordDelta?.basis).toBe(saved.id);
    // An edit inside one module keeps the other module's unit.
    expect(unitOf(next, "app/main.tsx")).toBe(unitOf(saved, "app/main.tsx"));
    expect(unitOf(next, "app/view.tsx")).not.toBe(unitOf(saved, "app/view.tsx"));

    const issued = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(saved),
      binding: BINDING,
    });
    expect(issued.basis).toBe(saved.id);
    expect(issued.units).toEqual([unitOf(next, "app/view.tsx")]);
    const decoded = decodeNfSuccessorV1(issued.bytes, { verify: "stored" }, held(saved));
    expect(decoded).toMatchObject({
      projection: "client",
      basis: saved.id,
      correspondence: null,
      binding: BINDING,
      record: { id: next.id, value: recordOf(next) },
    });
    expect(decoded.units.map((unit) => unit.unit.path)).toEqual(["app/view.tsx"]);
    // The unit is spliced as retained; the record travels as its one changed row.
    const message = Buffer.from(issued.bytes);
    expect(message.includes(Buffer.from(next.units.get(unitOf(next, "app/view.tsx"))!))).toBe(true);
    expect(message.includes(Buffer.from(next.recordBytes))).toBe(false);
    expect((JSON.parse(message.toString()) as { record: unknown }).record).toEqual({
      id: next.id,
      delta: {
        set: {},
        put: { units: [{ path: "app/view.tsx", unitId: unitOf(next, "app/view.tsx") }] },
        drop: {},
      },
    });
    // Warm = cold: the page that applies the build-time delta holds the record the whole
    // message carries (the decode above rebuilt it and checked it against its id).
    const whole = issueInterpretedSuccessorV1({
      target: issuedRecordOfPreparedV1(await preparedFor("two")),
      basis: basisOf(saved),
      binding: BINDING,
    });
    expect(Buffer.from(whole.bytes).includes(Buffer.from(next.recordBytes))).toBe(true);
    expect(decodeNfSuccessorV1(whole.bytes, { verify: "stored" }, held(saved)).record).toEqual(
      decoded.record,
    );
    // A page on another record receives the whole record.
    const other = await issuedRecordFor("three");
    const elsewhere = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(other),
      binding: BINDING,
    });
    expect(Buffer.from(elsewhere.bytes).includes(Buffer.from(next.recordBytes))).toBe(true);
    // A program host receives the whole record, spliced as retained.
    const envelope = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(saved),
      binding: PROGRAM,
    });
    expect(Buffer.from(envelope.bytes).includes(Buffer.from(next.recordBytes))).toBe(true);

    // The host already runs the target: nothing to send.
    expect(
      issueInterpretedSuccessorV1({ target: next, basis: basisOf(next), binding: BINDING }).units,
    ).toEqual([]);
  });

  it("sends a page on the previous record each new client unit as the delta computed against it", async () => {
    const savedPrepared = await preparedFor("one");
    const saved = issuedRecordOfPreparedV1(savedPrepared);
    const next = issuedRecordOfPreparedV1(await preparedFor("two"), savedPrepared);
    const view = unitOf(next, "app/view.tsx");
    // The authoring side computed the delta against the record pages run: the record is data.
    expect(next.unitDeltas?.basis).toBe(saved.id);
    expect([...next.unitDeltas!.units.keys()]).toEqual([view]);
    expect(structuredClone(next)).toEqual(next);
    let issued!: ReturnType<typeof issueInterpretedSuccessorV1>;
    const counts = countedWork(() => {
      issued = issueInterpretedSuccessorV1({
        target: next,
        basis: basisOf(saved),
        binding: BINDING,
      });
    });
    expect(counts.get("project-service.interpreted-successor.unit-deltas")).toBe(1);
    expect(issued.units).toEqual([view]);
    const carried = (
      JSON.parse(Buffer.from(issued.bytes).toString()) as {
        units: { id: string; basis?: string; delta?: unknown }[];
      }
    ).units;
    expect(carried).toEqual([
      { id: view, basis: unitOf(saved, "app/view.tsx"), delta: expect.any(Object) },
    ]);
    // Warm = cold: the page applies the delta to the unit it holds and builds the unit whose
    // bytes the whole message carries.
    const whole = issueInterpretedSuccessorV1({
      target: issuedRecordOfPreparedV1(await preparedFor("two")),
      basis: basisOf(saved),
      binding: BINDING,
    });
    expect(issued.bytes.byteLength).toBeLessThan(whole.bytes.byteLength);
    const applied = decodeNfSuccessorV1(
      issued.bytes,
      { verify: "stored" },
      held(saved),
      heldUnit(savedPrepared),
    ).units;
    const sent = decodeNfSuccessorV1(whole.bytes, { verify: "stored" }, held(saved)).units;
    expect(applied.map((row) => [row.id, nfUnitBytesV1(row.unit, row.node)])).toEqual(
      sent.map((row) => [row.id, nfUnitBytesV1(row.unit, row.node)]),
    );
    expect(nfUnitBytesV1(applied[0]!.unit, applied[0]!.node)).toEqual(next.units.get(view));
    // A page on another record and a program host receive the unit's bytes.
    const other = await issuedRecordFor("three");
    for (const [basis, binding] of [
      [basisOf(other), BINDING],
      [basisOf(saved), PROGRAM],
    ] as const) {
      const message = issueInterpretedSuccessorV1({ target: next, basis, binding });
      expect(Buffer.from(message.bytes).includes(Buffer.from(next.units.get(view)!))).toBe(true);
    }
  });

  it("leaves out, and counts, a unit delta that does not rebuild the unit: the page gets its bytes", async () => {
    const savedPrepared = await preparedFor("one");
    const nextPrepared = await preparedFor("two");
    deltaFault.wrong = true;
    let next!: ReturnType<typeof issuedRecordOfPreparedV1>;
    let counts: Map<string, number>;
    try {
      counts = countedWork(() => {
        next = issuedRecordOfPreparedV1(nextPrepared, savedPrepared);
      });
    } finally {
      deltaFault.wrong = false;
    }
    expect(counts.get("project-service.interpreted-successor.unit-delta-mismatches")).toBe(1);
    expect(next.unitDeltas).toBeUndefined();
    const view = unitOf(next, "app/view.tsx");
    const message = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(issuedRecordOfPreparedV1(savedPrepared)),
      binding: BINDING,
    });
    expect(Buffer.from(message.bytes).includes(Buffer.from(next.units.get(view)!))).toBe(true);
  });

  it("answers a host that already runs the target with an identity message: no units, no reset", async () => {
    const saved = await issuedRecordFor("one");
    const next = await issuedRecordFor("two");
    // Whatever transition authored the target, the host moves from it to itself.
    const transition: InterpretedTransitionV1 = {
      predecessor: saved.id,
      step: "accepted",
      breaks: [{ scope: "module", path: "app/view.tsx", name: "View" }],
    };
    for (const authored of [transition, null]) {
      const issued = issueInterpretedSuccessorV1({
        target: next,
        basis: basisOf(next),
        transition: authored,
        binding: BINDING,
      });
      expect(issued).toMatchObject({ basis: next.id, units: [] });
      expect(issued.correspondence).toEqual({
        previous: next.id,
        next: next.id,
        step: "accepted",
        breaks: [],
      });
      expect(
        decodeNfSuccessorV1(issued.bytes, { verify: "stored" }, held(next)).correspondence,
      ).toEqual(issued.correspondence);
    }
    // A release whose client record is unchanged (a server-only edit) is built against the same
    // record: a page on it receives the empty record delta, not the whole record.
    const twoPrepared = await preparedFor("two");
    const unchanged = issuedRecordOfPreparedV1(twoPrepared, twoPrepared);
    expect(unchanged.recordDelta?.basis).toBe(next.id);
    const pushed = issueInterpretedSuccessorV1({
      target: unchanged,
      basis: basisOf(next),
      binding: BINDING,
    });
    expect(Buffer.from(pushed.bytes).includes(Buffer.from(next.recordBytes))).toBe(false);
    expect(
      (JSON.parse(Buffer.from(pushed.bytes).toString()) as { record: unknown }).record,
    ).toEqual({ id: next.id, delta: { set: {}, put: {}, drop: {} } });
    expect(
      decodeNfSuccessorV1(pushed.bytes, { verify: "stored" }, held(next)).record.value,
    ).toEqual(recordOf(next));
  });

  it("sends every unit and no evidence when the basis is unknown", async () => {
    const saved = await issuedRecordFor("one");
    const next = await issuedRecordFor("two");
    const retention = createIssuedRecordRetentionV1();
    retention.retain(next, { predecessor: saved.id, step: "accepted", ...NO_PINS });
    const unknown = `b3:${"9".repeat(32)}`;
    expect(retention.resolveBasis(unknown, [publication([next])])).toBeNull();
    const issued = issueInterpretedSuccessorV1({
      target: next,
      basis: retention.resolveBasis(unknown, []),
      transition: retention.transition(next.id) ?? null,
      binding: BINDING,
    });
    expect(issued).toMatchObject({ basis: null, correspondence: null });
    expect(issued.units).toEqual(next.roster.units.map((row) => row.unitId));
    expect(decodeNfSuccessorV1(issued.bytes, { verify: "stored" }).units).toHaveLength(2);
  });

  it("states correspondence only when the basis is the authoring predecessor", async () => {
    const saved = await issuedRecordFor("one");
    const next = await issuedRecordFor("two");
    const other = await issuedRecordFor("three");
    const transition: InterpretedTransitionV1 = {
      predecessor: saved.id,
      step: "accepted",
      breaks: [{ scope: "module", path: "app/view.tsx", name: "View" }],
    };
    const issued = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(saved),
      transition,
      binding: BINDING,
    });
    expect(issued.correspondence).toEqual({
      previous: saved.id,
      next: next.id,
      step: "accepted",
      breaks: transition.breaks,
    });
    expect(
      decodeNfSuccessorV1(issued.bytes, { verify: "stored" }, held(saved)).correspondence,
    ).toEqual(issued.correspondence);
    // A host on another record gets the units it lacks but no carried state.
    const elsewhere = issueInterpretedSuccessorV1({
      target: next,
      basis: basisOf(other),
      transition,
      binding: BINDING,
    });
    expect(elsewhere).toMatchObject({
      basis: other.id,
      correspondence: null,
      units: [unitOf(next, "app/view.tsx")],
    });
    const none = issueInterpretedSuccessorV1({
      target: next,
      basis: null,
      transition,
      binding: BINDING,
    });
    expect(none.correspondence).toBeNull();
  });

  it("looks a basis up in memory, then in a durable publication, and verifies durable bytes", async () => {
    const saved = await issuedRecordFor("one");
    const next = await issuedRecordFor("two");
    const retention = createIssuedRecordRetentionV1();
    // Memory first.
    const release = retention.retain(saved);
    const again = retention.retain(saved);
    expect(retention.resolveBasis(saved.id, [])).toEqual(basisOf(saved));
    release();
    release();
    expect(retention.size).toBe(1);
    again();
    expect(retention.size).toBe(0);
    // Then the durable publication: the record and its units read as stored.
    const durable = publication([saved, next]);
    expect(retention.resolveBasis(saved.id, [publication([]), durable])).toEqual(basisOf(saved));
    // A unit id is not a record.
    expect(retention.resolveBasis(unitOf(saved, "app/main.tsx"), [durable])).toBeNull();
    const published = publishedIssuedRecordV1(durable, next.id)!;
    const fromDurable = issueInterpretedSuccessorV1({
      target: published,
      basis: basisOf(saved),
      binding: BINDING,
    });
    expect(fromDurable.bytes).toEqual(
      issueInterpretedSuccessorV1({ target: next, basis: basisOf(saved), binding: BINDING }).bytes,
    );
    // Durable bytes that differ from their id refuse KST_EXECUTION_UNIT_UNDECODABLE when read.
    const corrupt = publishedIssuedRecordV1(
      publication([next], unitOf(next, "app/view.tsx")),
      next.id,
    )!;
    expect(() =>
      issueInterpretedSuccessorV1({ target: corrupt, basis: basisOf(saved), binding: BINDING }),
    ).toThrow(NfUnitError);
    expect(() => publishedIssuedRecordV1(publication([next], next.id), next.id)).toThrow(
      NfUnitError,
    );
  });
});
