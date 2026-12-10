import { hashCanonicalId } from "@karst/crypto";
import { expect, test } from "vitest";

import { authoredRefKey, buildAuthoredIndex } from "../src/authored-index";
import { phase1AuthoredImpactMatrix } from "../src/authoring-impact";
import { deriveProject } from "../src/project-derive";
import type { ProjectSnapshotV3 } from "../src/project-revision-values";

const bytes = new TextEncoder().encode("spread-impact");
const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: hashCanonicalId("apr2_b3:", bytes),
    acceptedRecordId: hashCanonicalId("aprr3_b3:", bytes),
  },
  head: {
    sessionId: "spread-impact",
    walEpoch: "spread-impact",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", bytes),
  },
  derivationContextId: hashCanonicalId("dc1_b3:", bytes),
};

async function bindingImpact(attributes: string) {
  const project = await deriveProject([
    {
      path: "app/main.tsx",
      source: `
    function before() {}
    function after() {}
    export function App(props: { onClick?: () => void }) {
      return <button ${attributes} />;
    }
  `,
    },
  ]);
  const index = buildAuthoredIndex(project, snapshot);
  const matrix = phase1AuthoredImpactMatrix(index, project, new Map(), { has: () => false });
  const element = index
    .list()
    .find((entry) => entry.ref.kind === "site" && entry.ref.siteKind === "element")!;
  const elementBindings = matrix.cells.find(
    (cell) =>
      cell.axis === "bindings" && authoredRefKey(cell.subject) === authoredRefKey(element.ref),
  )!.knowledge;
  const bindingSites = index
    .list()
    .filter((entry) => entry.ref.kind === "site" && entry.ref.siteKind === "binding");
  const relations = matrix.cells
    .filter((cell) => cell.axis === "bindings")
    .flatMap((cell) => cell.knowledge.relations);
  const targets = relations.flatMap((relation) =>
    relation.to.kind === "module-declaration" ? [relation.to.name] : [],
  );
  return { elementBindings, bindingSites, targets };
}

test("opaque spread binding knowledge is unknown rather than exact absence", async () => {
  const { elementBindings, bindingSites } = await bindingImpact("{...props}");
  expect(elementBindings).toMatchObject({
    precision: "unknown",
    relations: [],
    gaps: [expect.objectContaining({ phase: "observation" })],
  });
  expect(bindingSites).toEqual([]);
});

test("a known spread handler without a named binding site opens a resolution gap", async () => {
  const { elementBindings, bindingSites } = await bindingImpact("{...{ onClick: after }}");
  expect(elementBindings).toMatchObject({
    precision: "unknown",
    relations: [],
    gaps: [expect.objectContaining({ phase: "resolution" })],
  });
  expect(bindingSites).toEqual([]);
});

test.each(["{...props}", "{...{ onClick: after }}"])(
  "a later spread does not preserve an overridden explicit handler edge: %s",
  async (spread) => {
    const { elementBindings, targets } = await bindingImpact(`onClick={before} ${spread}`);
    expect(elementBindings.precision).toBe("unknown");
    expect(targets).not.toContain("before");
    // A spread does not acquire the replaced explicit attribute's site.
    expect(targets).not.toContain("after");
  },
);

test("a later explicit handler restores its edge while opaque extra bindings remain unknown", async () => {
  const { elementBindings, targets } = await bindingImpact("{...props} onClick={after}");
  expect(elementBindings.precision).toBe("unknown");
  expect(targets).toContain("after");
  expect(targets).not.toContain("before");
});

test("a closed non-event spread leaves the explicit handler edge intact", async () => {
  const { elementBindings, targets } = await bindingImpact(
    'onClick={before} {...{ title: "label" }}',
  );
  expect(elementBindings.precision).toBe("exact");
  expect(targets).toContain("before");
});
