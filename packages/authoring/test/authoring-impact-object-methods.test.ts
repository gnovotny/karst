import { hashCanonicalId } from "@karst/crypto";
import { expect, test } from "vitest";

import { authoredRefKey, buildAuthoredIndex } from "../src/authored-index";
import { phase1AuthoredImpactMatrix } from "../src/authoring-impact";
import { deriveProject } from "../src/project-derive";
import type { ProjectSnapshotV3 } from "../src/project-revision-values";

const bytes = new TextEncoder().encode("method-impact");
const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: hashCanonicalId("apr2_b3:", bytes),
    acceptedRecordId: hashCanonicalId("aprr3_b3:", bytes),
  },
  head: {
    sessionId: "method-impact",
    walEpoch: "method-impact",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", bytes),
  },
  derivationContextId: hashCanonicalId("dc1_b3:", bytes),
};

async function impact(source: string) {
  const project = await deriveProject([{ path: "src/App.tsx", source }]);
  const index = buildAuthoredIndex(project, snapshot);
  const matrix = phase1AuthoredImpactMatrix(index, project, new Map(), { has: () => false });
  const declaration = (name: string) =>
    index
      .list()
      .find((entry) => entry.ref.kind === "module-declaration" && entry.ref.name === name)!.ref;
  const knowledge = (name: string, axis: "calls" | "effects") =>
    matrix.cells.find(
      (cell) =>
        authoredRefKey(cell.subject) === authoredRefKey(declaration(name)) && cell.axis === axis,
    )!.knowledge;
  return { declaration, knowledge };
}

test("an unresolved receiver field stays visible as an impact gap", async () => {
  const { knowledge } = await impact(`import { createSignal } from "solid-js";
    export const [receiver, setReceiver] = createSignal({ value: this });`);
  expect(knowledge("receiver", "calls")).toMatchObject({
    precision: "unknown",
    relations: [],
    gaps: [
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          message: expect.stringContaining("field value This"),
        }),
      }),
    ],
  });
});

test("native methods retain body calls and the requirement for body effect evidence", async () => {
  const { declaration, knowledge } = await impact(`
    import { createSignal } from "solid-js";
    export function peer() { return 1; }
    export const [receiver, setReceiver] = createSignal({ label: "receiver", method() { peer(); return this.label; } });
    export function App() { return <button onClick={() => receiver().method()}>invoke</button>; }
  `);
  expect(knowledge("receiver", "calls").relations).toContainEqual(
    expect.objectContaining({ to: declaration("peer") }),
  );
  expect(knowledge("receiver", "effects").precision).toBe("unknown");
});
