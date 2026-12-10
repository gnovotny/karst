// @isolated-worker: mocks the TypeScript package to see that the projection parses no source.
import { describe, expect, it, vi } from "vitest";
import { deriveApplicationProjectionV1 } from "../src/application-projection.js";
import { applicationProjectionCollectionsV1 } from "../src/application-projection-inputs.js";
import { applicationProjectionAtV1 } from "../src/application-write.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import type { SourceTargetSnapshotV1 } from "../src/source-target-authoring.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

/** The path of every TypeScript source parse, in order. */
const parsed = vi.hoisted(() => [] as string[]);
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof import("@typescript/typescript6") }>())
    .default;
  const counted = {
    ...actual,
    createSourceFile: (...args: Parameters<typeof actual.createSourceFile>) => {
      parsed.push(args[0]);
      return actual.createSourceFile(...args);
    },
  };
  return { ...counted, default: counted };
});

type Sources = readonly { readonly path: string; readonly source: string }[];
const SOURCES: Sources = [
  {
    path: "src/app.tsx",
    source: [
      'import { Card } from "./card";',
      'import { LIMIT } from "./limits";',
      "export function App() {",
      "  return <main><Card count={LIMIT} /></main>;",
      "}",
      "",
    ].join("\n"),
  },
  {
    path: "src/card.tsx",
    source: [
      "export function Card(props: { count: number }) {",
      "  return <section>{props.count}</section>;",
      "}",
      "",
    ].join("\n"),
  },
  { path: "src/limits.ts", source: "export const LIMIT = 3;\n" },
];
const EDITED: Sources = SOURCES.map((file) =>
  file.path === "src/limits.ts" ? { ...file, source: "export const LIMIT = 4;\n" } : file,
);

describe("application projection reuse", () => {
  it("reuses a revision's projection and parses no source", async () => {
    const first = await fixtureSnapshotV1(SOURCES);
    const second = await fixtureSnapshotV1(EDITED);
    // Each snapshot carries one NF object per accepted revision.
    const adapter = {};
    const at = async (snapshot: SourceTargetSnapshotV1) => {
      parsed.length = 0;
      const read = await applicationProjectionAtV1(adapter, snapshot);
      if (read.kind !== "projection") throw new Error("the projection refused");
      return { projection: read.projection, parsed: [...parsed] };
    };

    // The first call reads NF and its spans: signatures slice the text, no module is parsed.
    const cold = await at(first);
    expect(cold.parsed).toEqual([]);
    expect(cold.projection.details["decl:card#Card"]?.signature).toBeDefined();
    // The same revision again: the same projection, no parse.
    const again = await at({ ...first });
    expect(again.parsed).toEqual([]);
    expect(again.projection).toBe(cold.projection);
    // The next revision parses nothing either and equals a derivation from fresh facts.
    const next = await at(second);
    expect(next.parsed).toEqual([]);
    expect(next.projection).toEqual(
      deriveApplicationProjectionV1({
        facts: targetSourceFactsV1(second)!,
        norm: second.norm,
        collections: applicationProjectionCollectionsV1(second.norm),
      }),
    );
  });
});
