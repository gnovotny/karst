import { hashCanonicalId } from "@karst/crypto";
import type { ModuleEffects } from "@karst/nf-effects";
import { expect, test } from "vitest";

import { authoredRefKey, buildAuthoredIndex } from "../src/authored-index";
import { phase1AuthoredImpactMatrix } from "../src/authoring-impact";
import { deriveProject } from "../src/project-derive";
import type { ImpactAxis } from "../src/project-authoring-contracts";
import { IMPACT_AXES } from "../src/project-authoring-wire-contracts";
import type { ProjectSnapshotV3 } from "../src/project-revision-values.js";

const encoder = new TextEncoder();
const digest = <Prefix extends "apr2_b3:" | "aprr3_b3:" | "npr2_b3:" | "dc1_b3:">(
  prefix: Prefix,
  text: string,
) => hashCanonicalId(prefix, encoder.encode(text));

function snapshot(projectId: string): ProjectSnapshotV3 {
  return {
    revision: 3,
    accepted: {
      acceptedRevisionId: digest("apr2_b3:", `accepted:${projectId}`),
      acceptedRecordId: digest("aprr3_b3:", `record:${projectId}`),
    },
    head: {
      sessionId: "collection-impact-session",
      walEpoch: "collection-impact-epoch",
      seq: 0,
      projectId: digest("npr2_b3:", projectId),
    },
    derivationContextId: digest("dc1_b3:", "collection-impact-context"),
  };
}

async function impact(source: string, effects: ModuleEffects) {
  const path = "app/main.tsx";
  const project = await deriveProject([{ path, source }]);
  const index = buildAuthoredIndex(project, snapshot(project.id));
  const matrix = phase1AuthoredImpactMatrix(index, project, new Map([[path, effects]]), {
    has: () => false,
  });
  const declaration = (name: string) =>
    index
      .list()
      .find((entry) => entry.ref.kind === "module-declaration" && entry.ref.name === name)!.ref;
  const knowledge = (from: string, axis: ImpactAxis) =>
    matrix.cells.find(
      (cell) =>
        authoredRefKey(cell.subject) === authoredRefKey(declaration(from)) && cell.axis === axis,
    )!.knowledge;
  return { declaration, knowledge };
}

test("dotted and colon collection literals resolve through their canonical effect names", async () => {
  const { declaration, knowledge } = await impact(
    `
import { collection } from "karst/db";
export const Dotted = collection("foo.bar", { title: { type: "text" } });
export const Colon = collection("foo:bar", { title: { type: "text" } });
export function idle() { return 1; }
`,
    {
      functions: {
        idle: {
          name: "idle",
          effects: [
            { kind: "reads", subject: "foo.bar.title", tier: "entity" },
            { kind: "reads", subject: "foo:bar", tier: "entity" },
          ],
        },
      },
      callEdges: [],
      moduleState: [],
    },
  );
  expect(knowledge("idle", "reads").precision).toBe("conservative");
  expect(knowledge("idle", "reads").relations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ certainty: "possible", to: declaration("Dotted") }),
      expect.objectContaining({ certainty: "possible", to: declaration("Colon") }),
    ]),
  );
});

test("overlapping dotted collection names open a gap instead of choosing an owner", async () => {
  const { knowledge } = await impact(
    `
import { collection } from "karst/db";
export const Root = collection("foo", { bar: { type: "text" } });
export const Dotted = collection("foo.bar", { title: { type: "text" } });
export function idle() { return 1; }
`,
    {
      functions: {
        idle: { name: "idle", effects: [{ kind: "reads", subject: "foo.bar", tier: "exact" }] },
      },
      callEdges: [],
      moduleState: [],
    },
  );
  expect(knowledge("idle", "reads")).toMatchObject({
    precision: "unknown",
    relations: [],
    gaps: [expect.objectContaining({ phase: "resolution" })],
  });
});

test("module state and calls keep binder identity when a collection has the same name", async () => {
  const { declaration, knowledge } = await impact(
    `
import { collection } from "karst/db";
export const HitsCollection = collection("hits", { title: { type: "text" } });
let hits = 0;
export function helper() { return 1; }
export const HelperCollection = collection("helper", { title: { type: "text" } });
export function idle() { return helper() + hits; }
`,
    {
      functions: {
        idle: {
          name: "idle",
          effects: [
            { kind: "reads", subject: "module:hits", tier: "exact" },
            { kind: "calls", subject: "helper", tier: "exact" },
          ],
        },
      },
      callEdges: [],
      moduleState: [],
    },
  );
  expect(knowledge("idle", "reads")).toMatchObject({ precision: "unknown", relations: [] });
  expect(knowledge("idle", "calls").relations).toContainEqual(
    expect.objectContaining({ to: declaration("helper") }),
  );
});

test("a collection declaration's impact report is exact and records no callee", async () => {
  const { knowledge } = await impact(
    `
import { collection } from "karst/db";
export const Todos = collection("todos", { title: { type: "text" }, owner: { type: "relationship", collection: "users" } });
export function idle() { return 1; }
`,
    { functions: { idle: { name: "idle", effects: [] } }, callEdges: [], moduleState: [] },
  );
  for (const axis of IMPACT_AXES) {
    expect(knowledge("Todos", axis), axis).toEqual({ precision: "exact", relations: [] });
  }
});
