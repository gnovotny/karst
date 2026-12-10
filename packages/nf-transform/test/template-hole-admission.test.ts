/** `karst/templates` author-import admission: `hole` is its only named export. */
import { describe, expect, test } from "vitest";

import { normalizeProjectModules, type NormalizeProjectOptions } from "../src/project";
import { NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const VEHICLE: NormalizeProjectOptions = {
  catalogRecords: EMPTY_CATALOG_RECORDS,
  admitsVehicleSpecifier: () => true,
};

async function reject(source: string, options?: NormalizeProjectOptions): Promise<NormalizeError> {
  let caught: unknown;
  try {
    await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NormalizeError);
  return caught as NormalizeError;
}

describe("karst/templates admission", () => {
  test("an aliased hole import admits on the vehicle", async () => {
    const source =
      'import { hole as slot } from "karst/templates";\nexport function useIt() { return slot<string>("title"); }\n';
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], VEHICLE);
    expect(project.files[0]!.imports).toEqual([
      { local: "slot", imported: "hole", specifier: "karst/templates" },
    ]);
  });

  test("unknown names refuse with the closed candidate list", async () => {
    const err = await reject(
      'import { fill } from "karst/templates";\nexport function useIt() { return fill; }\n',
      VEHICLE,
    );
    expect(err.code).toBe("KST_UNRESOLVED_IMPORT");
    expect(err.repair?.params?.["candidates"]).toEqual(["hole", "instanceKey", "optionalMember"]);
  });

  test("namespace and default imports refuse", async () => {
    const star = await reject(
      'import * as T from "karst/templates";\nexport function useIt() { return T; }\n',
      VEHICLE,
    );
    expect(star.code).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
    expect(star.message).toContain("namespace imports are not admitted");
    const dflt = await reject(
      'import T from "karst/templates";\nexport function useIt() { return T; }\n',
      VEHICLE,
    );
    expect(dflt.code).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  });

  test("a non-vehicle project refuses the specifier", async () => {
    const err = await reject(
      'import { hole } from "karst/templates";\nexport function useIt() { return hole; }\n',
    );
    expect(err.code).toBe("KST_UNRESOLVED_IMPORT");
  });
});
