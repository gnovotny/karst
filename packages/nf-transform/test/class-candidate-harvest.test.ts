import { describe, expect, test } from "vitest";

import { normalizeProjectModules } from "./solid-source";
import { normalizeProject } from "../src/styled-project";
import { projectInput } from "./support/project-input";
import {
  DECLARATIONS,
  HARVEST_ADMISSION,
  WORKSPACE_PROVENANCE,
  harvest,
  candidates,
} from "./support/class-candidate-harvest";
import { cn as catalogCn } from "../../catalog/src/solid/class-merge";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const DIFFERENTIAL_FIXTURES = [
  { name: "literal", argument: '"literal"' },
  { name: "array", argument: '["array", ["nested-array"]]' },
  { name: "object", argument: '{ "object-key": open }' },
  { name: "conditional", argument: 'open ? "branch-a" : "branch-b"' },
  { name: "logical", argument: 'open && "logical"' },
  { name: "logical fallback", argument: 'mode === "dark" || "text-black"' },
  { name: "nullish", argument: '(open ? null : "present") ?? "fallback"' },
  { name: "template", argument: '`p-4 ${open ? "block" : "hidden"}`' },
  { name: "nested helper", argument: 'cn("nested-helper", ["inner"])' },
  { name: "comparison", argument: 'mode === "dark" && "comparison-result"' },
] as const;

describe("structural class candidate harvest", () => {
  // The runtime side is the `cn` that `karst/catalog` exports, called natively.
  test("matches every statically enumerable token the catalog cn produces", async () => {
    const assignments = [
      { open: false, mode: "light" },
      { open: false, mode: "dark" },
      { open: true, mode: "light" },
      { open: true, mode: "dark" },
    ] as const;
    for (const fixture of DIFFERENTIAL_FIXTURES) {
      const evaluate = new Function("cn", "open", "mode", `return cn(${fixture.argument});`) as (
        cn: typeof catalogCn,
        open: boolean,
        mode: string,
      ) => string;
      const runtimeOutcomes = new Map<string, readonly string[]>();
      for (const assignment of assignments) {
        const tokens = evaluate(catalogCn, assignment.open, assignment.mode)
          .split(/\s+/u)
          .filter((token) => token !== "");
        runtimeOutcomes.set(JSON.stringify(tokens), tokens);
      }
      // The structural walk orders authored alternatives while runtime order is
      // assignment-specific, so compare the multiset across distinct outcomes.
      const runtimeTokens = [...runtimeOutcomes.values()].flat().sort();
      const staticallyHarvested = candidates(await harvest(`cn(${fixture.argument})`)).sort();
      expect(staticallyHarvested, fixture.name).toEqual(runtimeTokens);
    }
  });

  test.each(["class", "className"] as const)(
    "harvests conditional object keys from %s",
    async (attribute) => {
      const result = await harvest(
        '{ "p-4 flex": true, "bg-blue-500": color() === "blue", hidden: false }',
        attribute,
      );
      expect(candidates(result)).toEqual(["p-4", "flex", "bg-blue-500"]);
      expect(result.degradations).toEqual([]);
      expect(new Set(result.sites.map((site) => site.occurrencePath)).size).toBe(3);
    },
  );

  test("harvests Solid class with the same candidate and degradation authority", async () => {
    const staticResult = await harvest('"p-4 flex"', "class");
    expect(candidates(staticResult)).toEqual(["p-4", "flex"]);
    expect(staticResult.sites.every((site) => site.attribute === "class")).toBe(true);

    const dynamicResult = await harvest('"bg-" + color()', "class");
    expect(candidates(dynamicResult)).toEqual([]);
    expect(dynamicResult.degradations).toHaveLength(1);
    expect(dynamicResult.degradations[0]).toMatchObject({
      attribute: "class",
      diagnostic: { code: "KST_CLASS_STRING_NOT_STATIC" },
    });
  });

  test.each([
    ["static string order and duplicates", '"p-2 p-4 p-2"', ["p-2", "p-4", "p-2"]],
    [
      "nested arrays",
      `cn(["flex", ["gap-2", ["items-center"]]])`,
      ["flex", "gap-2", "items-center"],
    ],
    ["truthy-possible object keys", `cn({ block: open, hidden: false })`, ["block"]],
    ["conditional branches", `cn(open ? "block" : "hidden")`, ["block", "hidden"]],
    ["logical right arm", `cn(open && "flex")`, ["flex"]],
    ["logical fallback arm", `cn(mode === "dark" || "text-black")`, ["text-black"]],
    [
      "nullish alternatives",
      `cn((open ? null : "present") ?? "fallback")`,
      ["present", "fallback"],
    ],
    [
      "known template alternatives",
      `cn(\`p-4 \${open ? "block" : "hidden"}\`)`,
      ["p-4", "block", "p-4", "hidden"],
    ],
    ["nested helper", `cn("p-4", cn(["flex", ["gap-2"]]))`, ["p-4", "flex", "gap-2"]],
    ["nested helper in a template", `cn(\`p-4 \${cn("flex gap-2")}\`)`, ["p-4", "flex", "gap-2"]],
    ["nested helper in a concatenation", `cn("p-4 " + cn("flex"))`, ["p-4", "flex"]],
    ["comparison literal exclusion", `cn(mode === "dark" && "text-white")`, ["text-white"]],
  ])("harvests %s", async (_name, expression, expected) => {
    const result = await harvest(expression);
    expect(candidates(result)).toEqual(expected);
    expect(result.degradations).toEqual([]);
  });

  test.each([
    ["complete helper arm beside an unknown fragment", `cn("p-4", "bg-" + color())`, ["p-4"]],
    ["complete template token before an unknown", `cn(\`p-4 \${color()}\`)`, ["p-4"]],
    ["complete bare-attribute template token", "`p-4 ${color()}`", ["p-4"]],
    ["complete concatenated token before an unknown", `cn("p-4 " + color())`, ["p-4"]],
    ["complete array arm beside an unknown", `cn(["p-4", color()])`, ["p-4"]],
    ["complete object key beside an unknown", `cn({ "p-4": open }, color())`, ["p-4"]],
    ["complete token in a computed object key", `cn({ [\`p-4 \${color()}\`]: open })`, ["p-4"]],
    [
      "complete nested-helper token beside an unknown",
      `cn(\`p-4 \${cn("flex", color())}\`)`,
      ["p-4", "flex"],
    ],
    ["partial token before an unknown", `cn(\`p-\${color()}\`)`, []],
    ["whitespace-led token after an unknown", `cn(\`\${color()} p-4\`)`, ["p-4"]],
    ["only whitespace-delimited middle token", `cn(\`\${color()}p-4 flex \${color()}\`)`, ["flex"]],
  ])("prices %s without dropping complete tokens", async (_name, expression, expected) => {
    const result = await harvest(expression);

    expect(candidates(result)).toEqual(expected);
    expect(result.degradations).toHaveLength(1);
    expect(result.degradations[0]).toMatchObject({
      path: "app/main.tsx",
      diagnostic: { code: "KST_CLASS_STRING_NOT_STATIC" },
      origin: "session",
      generationTier: "workspace-author",
    });
  });

  test("emits one site per authored alternative expansion, including duplicates", async () => {
    const direct = await harvest(`cn(open ? "flex" : "flex")`);
    const template = await harvest(`cn(\`x-1 \${open ? "flex" : "flex"}\`)`);

    expect(candidates(direct)).toEqual(["flex", "flex"]);
    expect(candidates(template)).toEqual(["x-1", "flex", "x-1", "flex"]);
    expect(direct.degradations).toEqual([]);
    expect(template.degradations).toEqual([]);
  });

  test("candidate sites carry caller-supplied durable provenance and occurrence identity", async () => {
    const result = await harvest(`cn("p-4 p-4", { block: open })`);

    expect(result.sites).toHaveLength(3);
    expect(new Set(result.sites.map((site) => site.occurrencePath)).size).toBe(3);
    for (const site of result.sites) {
      expect(site).toMatchObject({
        modulePath: "app/main.tsx",
        attribute: "class",
        origin: "session",
        generationTier: "workspace-author",
      });
      expect(site.nodeId).toMatch(/^b3:/);
    }
  });

  test("staged degradations cannot be confused with legacy total class degrades", async () => {
    const modules = [
      {
        path: "app/main.tsx",
        source: `${DECLARATIONS}\nconst root = <div className={cn("p-4", open && "flex")} />;`,
      },
    ];
    const [legacy, styled] = await Promise.all([
      normalizeProjectModules(modules, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...HARVEST_ADMISSION,
      }),
      normalizeProject(projectInput(modules), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
        ...HARVEST_ADMISSION,
      }),
    ]);

    expect(legacy.classDegrades).toHaveLength(1);
    expect(styled).not.toHaveProperty("classDegrades");
    expect(candidates(styled.candidateHarvest)).toEqual(["p-4", "flex"]);
    expect(styled.candidateHarvest.degradations).toEqual([]);
  });

  test.each(["checkpoint recovery", "format migration"])(
    "%s supplies durable workspace provenance instead of a guessed default",
    async () => {
      const result = await harvest(`cn("p-4")`);
      expect(result.sites[0]).toMatchObject(WORKSPACE_PROVENANCE);
      expect(result.degradations).toEqual([]);
    },
  );
});
