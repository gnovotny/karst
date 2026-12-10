import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const prefix = 'import { CapabilityRoot as capability } from "effects-test-capability";';

for (const props of [
  '{...{ onClick: () => capability.storage.metadata("one") }}',
  "{...makeProps()}",
  'onClick={() => {}} {...{ onClick: () => capability.storage.metadata("one") }}',
  '{...{ ...{ onClick: () => capability.storage.metadata("one") } }}',
]) {
  test(`spread callbacks retain their effects: ${props}`, async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `${prefix}
      function makeProps() { return { onClick: () => capability.storage.metadata("one") }; }
      function View() { return <button ${props} />; }
    `,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const root = project.files[0]!.nf;
    const result = analyzeModule(root, { capabilityImports: [{ local: "capability", path: [] }] });
    expect(result.functions.View!.effects.map(renderEffect)).toContain("reads storage (exact)");
  });
}

test("enumerating an imported bag charges foreign reach even without calling a member", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: 'import { props } from "pkg"; function View() { return <div {...props} />; }',
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const result = analyzeModule(root, {
    foreignImports: [{ local: "props", imported: "props", specifier: "pkg" }],
    grants: [{ grant: "network" }],
  });
  expect(result.functions.View!.effects.map(renderEffect).sort()).toEqual([
    "calls foreign:pkg#props (envelope)",
    "calls grant:network (envelope)",
  ]);
});
