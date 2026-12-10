import { describe, expect, it } from "vitest";

import {
  classifyObservedTarget,
  type ObservedTargetResolution,
} from "../src/authoring-impact-classify";
import { phase1AuthoredImpactMatrix } from "../src/authoring-impact";
import type { AuthoredRef } from "../src/project-authoring-contracts";
import type { CatalogRoster, DerivedProject } from "../src/project-derive";

interface FixtureOptions {
  readonly authored?: string;
  readonly components?: readonly string[];
}

function fixture(options: FixtureOptions = {}) {
  const file = Object.freeze({
    path: "app/main.tsx",
    imports: Object.freeze([]),
  }) as unknown as DerivedProject["files"][number];
  const project = Object.freeze({
    files: Object.freeze([file]),
    exports: new Map<string, string>(),
  }) as unknown as DerivedProject;
  const components = options.components ?? [];
  const catalog: CatalogRoster = Object.freeze({
    has: (component: string) => components.includes(component),
  });
  const authored = options.authored;
  const resolveRef = (name: string): AuthoredRef | undefined =>
    name === authored
      ? Object.freeze({
          kind: "module-declaration" as const,
          path: file.path,
          declarationKind: "component" as const,
          name,
        })
      : undefined;
  return { project, file, catalog, resolveRef };
}

function classify(
  observedName: string,
  options: FixtureOptions = {},
  resolution: ObservedTargetResolution = {
    kind: "component-or-module",
    component: "TodoRow",
  },
) {
  const built = fixture(options);
  return classifyObservedTarget(
    built.project,
    built.catalog,
    built.file,
    observedName,
    resolution,
    built.resolveRef,
  );
}

describe("classifyObservedTarget", () => {
  it.each([
    ["html:div", undefined, [], "unknown"],
    ["Input.focus", undefined, ["Input"], "unknown"],
    ["Input.focus", "Input", ["Input"], "unknown"],
    ["Input.bogus", undefined, ["Input"], "unknown"],
    ["foo.bar", undefined, [], "unknown"],
    ["html:li", undefined, [], "unknown"],
    ["html:main", undefined, [], "unknown"],
    ["TodoScreen", "TodoScreen", [], "resolved"],
    ["mystery", undefined, [], "unknown"],
  ] as const)("classifies %s conservatively", (name, authored, components, expected) => {
    expect(classify(name, { authored, components }).kind).toBe(expected);
  });

  it("requires an injected catalog roster", () => {
    expect(() =>
      (phase1AuthoredImpactMatrix as unknown as (...args: readonly unknown[]) => unknown)(
        {},
        {},
        new Map(),
      ),
    ).toThrow(
      "impact producer fault: phase1AuthoredImpactMatrix was called without a catalog roster",
    );
    expect(classify("Input.focus").kind).toBe("unknown");
    expect(classify("Input.focus", { components: ["Input"] }).kind).toBe("unknown");
  });

  it("does not infer host authority from an unresolved identifier spelling", () => {
    expect(classify("saveDraft", {}, { kind: "unresolved" }).kind).toBe("unknown");
    expect(classify("div", {}, { kind: "unresolved" }).kind).toBe("unknown");
    expect(classify("html:div", {}, { kind: "effect-subject" }).kind).toBe("unknown");
  });

  it("recognizes an exact catalog component after authored resolution wins", () => {
    expect(classify("Dialog", { components: ["Dialog"] }).kind).toBe("non-authored");
    expect(classify("Dialog", { authored: "Dialog", components: ["Dialog"] }).kind).toBe(
      "resolved",
    );
  });
});
