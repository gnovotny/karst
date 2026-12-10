import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";
import {
  projectAnalysisPartsV1,
  restoredProjectAnalysisPartsV1,
} from "../src/project-analysis-parts.js";

const row = (owner: string, value: string) => Object.freeze({ owner, value });
const input = (rows: readonly object[]) => ({
  admissionConfiguration: { ssr: true },
  nativeActionCensus: { roots: [] },
  queries: rows,
  routerActions: [],
  diagnostics: [],
  diagnosticOwners: [],
  impact: {},
  roots: {},
  resolution: {},
  invalidations: [],
  inventories: {},
  readSet: null,
  incoming: [],
  outgoing: [],
  correspondence: [],
});

describe("restart analysis parts", () => {
  test("encodes only changed owner rows and restores the complete material", () => {
    const rows = Object.freeze(
      Array.from({ length: 100 }, (_, at) => row(`app/${at}.ts`, "before")),
    );
    const beforeInput = input(rows);
    const first = projectAnalysisPartsV1(beforeInput);
    const nextRows = Object.freeze(
      rows.map((entry, at) => (at === 42 ? row("app/42.ts", "after") : entry)),
    );
    const next = projectAnalysisPartsV1({ ...beforeInput, queries: nextRows });
    const prior = new Map(first.projectParts.map((part) => [part.objectId, part.bytes]));
    // One changed row and the query list change; unrelated rows keep their parts.
    expect(next.projectParts.filter((part) => !prior.has(part.objectId))).toHaveLength(2);
    expect(
      next.projectParts.filter((part) => prior.has(part.objectId)).length,
    ).toBeGreaterThanOrEqual(99);
    // A retained part keeps no bytes; reading them encodes the same bytes under the same id.
    for (const part of next.projectParts) {
      expect(hashCanonicalId("b3:", part.bytes)).toBe(part.objectId);
      expect(part.bytes.byteLength).toBe(part.byteLength);
      if (prior.has(part.objectId)) expect(part.bytes).toEqual(prior.get(part.objectId));
    }
    expect(restoredProjectAnalysisPartsV1(next.projectUnit, next.projectParts)).toEqual(
      input(nextRows),
    );
    expect(() =>
      restoredProjectAnalysisPartsV1(next.projectUnit, next.projectParts.slice(1)),
    ).toThrow("part is missing");
    // Decoded parts are plain id/bytes records.
    const copies = next.projectParts.map(({ objectId, byteLength, bytes }) => ({
      objectId,
      byteLength,
      bytes: Uint8Array.from(bytes),
    }));
    expect(restoredProjectAnalysisPartsV1(next.projectUnit, copies)).toEqual(input(nextRows));
  });
  test("a retained part whose value changed after encoding refuses to produce bytes", () => {
    const changing = { owner: "app/0.ts", value: "before" };
    projectAnalysisPartsV1(input([changing]));
    changing.value = "after";
    // The row's part is reused by identity; reading its bytes checks them against its id.
    const next = projectAnalysisPartsV1(input([changing]));
    expect(() => next.projectParts.map((part) => part.bytes)).toThrow(
      "project analysis part changed after encoding",
    );
  });
  test("stores one page per read-set node and replaces only the edited path", () => {
    const leaf = (id: string) =>
      Object.freeze({ id, value: { path: id, expected: id }, children: Object.freeze([]) });
    const leaves = Object.freeze(Array.from({ length: 100 }, (_, at) => leaf(`app/${at}.ts`)));
    const root = (rows: readonly object[]) =>
      Object.freeze({
        id: "root",
        value: null,
        children: Object.freeze(rows.map((node, at) => Object.freeze([String(at), node] as const))),
      });
    const before = { ...input([]), readSet: root(leaves) };
    const first = projectAnalysisPartsV1(before);
    const pages = first.projectParts
      .map((part) => JSON.parse(new TextDecoder().decode(part.bytes)))
      .filter((page) => page.kind === "read-set");
    expect(pages).toHaveLength(101);
    const after = {
      ...before,
      readSet: root(leaves.map((node, at) => (at === 42 ? leaf("app/42-next.ts") : node))),
    };
    const next = projectAnalysisPartsV1(after);
    const retained = new Set(first.projectParts.map((part) => part.objectId));
    expect(next.projectParts.filter((part) => !retained.has(part.objectId))).toHaveLength(2);
    expect(restoredProjectAnalysisPartsV1(next.projectUnit, next.projectParts)).toEqual(after);
  });
});
