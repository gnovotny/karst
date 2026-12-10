// Wire site rows: a unit's bytes carry each authored-site row in wire form,
// and decoding rebuilds exactly the rows the issuer prepared from the unit's module NF.
import { expect, it } from "vitest";
import { decodeNfUnitV1 } from "@karst/nf-core";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { clientInputForRevision } from "../src/compile/client-input";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";

const files = [
  {
    path: "app/main.tsx",
    source: `import { For } from "solid-js";
import { Row } from "./row";
const LABELS = ["a", "b"];
export default function App() {
  const title = "Rows";
  const Item = (props: { label: string }) => <li>{props.label}</li>;
  return <main class="p-4"><h1>{title}</h1><ul><For each={LABELS}>{label => { const Pick = Item; return <><Row label={label} /><Pick label={label} /></>; }}</For></ul></main>;
}`,
  },
  {
    path: "app/row.tsx",
    source: `export function Row(props: { label: string }) { return <span class="row"><b>{props.label}</b></span>; }`,
  },
];

it("rebuilds every prepared site row from its wire form", async () => {
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "sites", activationId: "sites" },
  });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const projectId = `npr2_b3:${"a".repeat(32)}` as const;
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    projectId,
    sessionId: "sites",
    walEpoch: "epoch",
    seq: 0,
  });
  const transport = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: roster,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: transport.entry,
    transport: interpretedClientTransportOfLaneInputV1(transport),
    installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
  })!;
  const rows = [...prepared.units.values()].flatMap(({ unit }) => unit.sites);
  // The fixture reaches every derived relation: nested and component-scope containers, element
  // parents within one container, and component, lexical, control-flow and fragment heads.
  expect(
    rows.some(
      (row) =>
        row.kind === "declaration" && row.declarations.some((ref) => ref.scope === "component"),
    ),
  ).toBe(true);
  expect(rows.some((row) => row.kind === "element" && row.syntacticParent !== null)).toBe(true);
  expect(
    rows.some(
      (row) =>
        row.kind === "element" &&
        row.syntacticParent === null &&
        row.ref.container.kind === "declaration",
    ),
  ).toBe(true);
  expect(new Set(rows.flatMap((row) => (row.kind === "element" ? [row.head.kind] : [])))).toEqual(
    new Set(["intrinsic", "component", "lexical", "control-flow", "fragment"]),
  );
  for (const { unit, bytes } of prepared.units.values()) {
    const wire = JSON.parse(new TextDecoder().decode(bytes)) as { sites: unknown[] };
    expect(wire.sites).toHaveLength(unit.sites.length);
    expect(wire.sites.every((row) => Array.isArray(row))).toBe(true);
    expect(decodeNfUnitV1(bytes, { verify: "stored" }).unit.sites).toEqual(unit.sites);
  }
  // One byte form: an intrinsic head travels as its tag only.
  const { bytes } = prepared.units.get("app/row.tsx")!;
  const wire = JSON.parse(new TextDecoder().decode(bytes)) as { sites: unknown[][] };
  const at = wire.sites.findIndex((row) => row[0] === 3 && row[6] === "span");
  wire.sites[at]![6] = { kind: "intrinsic", tag: "span" };
  expect(() => decodeNfUnitV1(wire, { verify: "issuer" })).toThrow(`malformed at sites[${at}]`);
});
