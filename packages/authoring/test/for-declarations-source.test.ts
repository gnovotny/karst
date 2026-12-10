import { expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { encodeAuthoredSiteRoster } from "@karst/atlas";
import { deriveColdSemanticProject } from "../src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const head = (seq: number) => ({
  sessionId: "for-source",
  walEpoch: "epoch",
  seq,
  projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(String(seq))),
});

it("multiple For declarations keep exact initializer and trailing slot roles", async () => {
  const authored = `
export function App() {
  let total = 0;
  for (let i = 0, step = i + 1; i < 2; i++) total += step;
  return <main>{total}</main>;
}`;
  const project = await deriveColdSemanticProject([{ path: "src/App.tsx", source: authored }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, head(0));
  const forSteps = roster.rows.flatMap((row) =>
    row.occurrencePath.filter((step) => step.parentKind === "For"),
  );
  // `For` is `[init: VarDeclList, test, update, body]` (no atoms), so the body is child 3.
  expect(forSteps).toEqual([{ parentKind: "For", role: "body", index: 3 }]);
  expect(() => encodeAuthoredSiteRoster(roster)).not.toThrow();
  const loop = roster.rows.find((row) => row.kind === "statement" && row.nfKind === "For")!;
  expect(authored.slice(loop.span.start, loop.span.end)).toBe(
    "for (let i = 0, step = i + 1; i < 2; i++) total += step;",
  );
});
