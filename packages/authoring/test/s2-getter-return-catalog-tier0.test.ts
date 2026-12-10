import { describe, expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { checkCatalogTier0V1 } from "../src/project-derive";
import { SolidCatalogSurface } from "../src/solid-catalog-surface";
import { S2_INSTALLED_GETTER_SOURCE } from "./fixtures/s2-installed-getter-source";

const encoder = new TextEncoder();
const solidCatalog = SolidCatalogSurface.open();

function walkElements(node: NormNode, visit: (node: NormNode) => void): void {
  if (node.kind === "Element") visit(node);
  for (const child of node.children) walkElements(child, visit);
}

function derivationContext() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: `${kind}-fixture`, version: "1", bytes: encoder.encode(kind) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

async function coldFacts(source: string, stylesheet?: string) {
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: [
          { path: "src/app.tsx", kind: "module", bytes: encoder.encode(source) },
          ...(stylesheet === undefined
            ? []
            : [
                {
                  path: "src/app.css",
                  kind: "stylesheet" as const,
                  bytes: encoder.encode(stylesheet),
                },
              ]),
        ],
      },
      assets: { revision: 1, assets: [] },
      derivationContext: derivationContext(),
    },
    new AbortController().signal,
  );
  return facts;
}

describe("installed getter-return catalog Tier-0", () => {
  test("production catalog derivation admits the installed proof source", async () => {
    const facts = await coldFacts(S2_INSTALLED_GETTER_SOURCE, "main {}\n");
    const file = facts.derived.files.find((row) => row.path === "src/app.tsx");
    expect(file).toBeDefined();
    const { sites } = checkCatalogTier0V1(solidCatalog, facts, null);
    expect(sites.length).toBeGreaterThan(0);
    expect(sites.every((site) => site.result.ok)).toBe(true);
    const getterCells = sites.filter((site) => site.component === "GetterCell");
    expect(getterCells.map((site) => site.resolved.kind)).toEqual(["component", "component"]);
  });

  test("production custom sites retain compiled source without projecting props", async () => {
    const facts = await coldFacts(
      [
        'function makeLabel(): string { return "inner"; }',
        "function Label(props: { text: string }) { return <div />; }",
        "export function App() {",
        "  const label = makeLabel();",
        "  return <Label text={label} />;",
        "}",
        "",
      ].join("\n"),
    );
    const file = facts.derived.files[0]!;
    let labelElement: NormNode | undefined;
    walkElements(file.module.nf, (element) => {
      if (element.atoms[0] === "Label") labelElement = element;
    });
    const label = labelElement!.children[0]!.children.find(
      (child) => child.kind === "Attr" && child.atoms[0] === "text",
    )!.children[0]!;
    expect(file.module.retainedCompiledExpressions?.has(label)).toBe(true);

    const site = checkCatalogTier0V1(solidCatalog, facts, null).sites.find(
      (entry) => entry.siteId === labelElement!.id,
    )!;
    expect(site.result).toEqual({ ok: true });
    expect(site.resolved.kind).toBe("component");
  });

  test("production platform sites retain a component-value child without projecting it", async () => {
    const facts = await coldFacts(
      [
        'import { createSignal, Show } from "solid-js";',
        "export function App() {",
        "  const [mode, setMode] = createSignal(false);",
        "  return <Show when={mode()}>{mode()}</Show>;",
        "}",
        "",
      ].join("\n"),
    );
    const file = facts.derived.files[0]!;
    let show: NormNode | undefined;
    walkElements(file.module.nf, (element) => {
      if (element.atoms[0] === "Show") show = element;
    });
    const child = show!.children.find((node) => node.kind === "Call")!;
    expect(file.module.retainedCompiledExpressions?.has(child)).toBe(true);

    const site = checkCatalogTier0V1(solidCatalog, facts, null).sites.find(
      (entry) => entry.siteId === show!.id,
    )!;
    expect(site.result).toEqual({ ok: true });
    expect(site.resolved.kind).toBe("platform");
  });

  test("production sites retain children of ordinary platform slots without projecting them", async () => {
    for (const component of ["Switch", "Loading", "Errored"] as const) {
      const facts = await coldFacts(
        [
          `import { createSignal, ${component} } from "solid-js";`,
          "export function App() {",
          "  const [mode, setMode] = createSignal(false);",
          `  return <${component}>{mode()}</${component}>;`,
          "}",
          "",
        ].join("\n"),
      );
      const file = facts.derived.files[0]!;
      let platform: NormNode | undefined;
      walkElements(file.module.nf, (element) => {
        if (element.atoms[0] === component) platform = element;
      });
      const child = platform!.children.find((node) => node.kind === "Call")!;
      expect(file.module.retainedCompiledExpressions?.has(child)).toBe(true);
      const site = checkCatalogTier0V1(solidCatalog, facts, null).sites.find(
        (entry) => entry.siteId === platform!.id,
      )!;
      expect(site.result).toEqual({ ok: true });
      expect(site.resolved.kind).toBe("platform");
    }
  });

  test("production intrinsic sites retain compiled handlers without projecting props", async () => {
    const facts = await coldFacts(
      [
        "function makeHandler(): () => void { return () => {}; }",
        "export function App() {",
        "  return <button onClick={makeHandler()}>Save</button>;",
        "}",
        "",
      ].join("\n"),
    );
    const file = facts.derived.files[0]!;
    let button: NormNode | undefined;
    walkElements(file.module.nf, (element) => {
      if (element.atoms[0] === "button") button = element;
    });
    expect(button).toBeDefined();

    const site = checkCatalogTier0V1(solidCatalog, facts, null).sites.find(
      (candidate) => candidate.siteId === button!.id,
    );
    expect(site?.result).toEqual({ ok: true });
    expect(site!.resolved.kind).toBe("intrinsic");
    const handler = button!.children[0]!.children.find(
      (child) => child.kind === "Attr" && child.atoms[0] === "onClick",
    )!.children[0]!;
    expect(file.module.retainedCompiledExpressions?.has(handler)).toBe(true);
  });
});
