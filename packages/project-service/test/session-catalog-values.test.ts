import { describe, expect, it } from "vitest";

import {
  closeSessionCatalogValuesV1,
  STATIC_SESSION_CATALOG_VALUES_V1,
} from "../src/session-catalog-values.js";

const wire = (): Record<string, unknown> =>
  JSON.parse(JSON.stringify(STATIC_SESSION_CATALOG_VALUES_V1)) as Record<string, unknown>;

describe("session catalog values", () => {
  it("closes the static values round-tripped through JSON", () => {
    const closed = closeSessionCatalogValuesV1(wire());
    expect(closed).toEqual(STATIC_SESSION_CATALOG_VALUES_V1);
    expect(Object.isFrozen(closed.componentClasses.Button!.variants)).toBe(true);
  });

  it("refuses a contract whose hashes do not match and tables of unknown shape", () => {
    const contract = wire();
    const styleContract = contract.styleContract as { stylesheet: { css: string } };
    // Same length, so only the content hash disagrees.
    styleContract.stylesheet.css = styleContract.stylesheet.css.replace("0", "1");
    expect(() => closeSessionCatalogValuesV1(contract)).toThrow(
      expect.objectContaining({ code: "KST_STYLE_COMPILER_PIN_MISMATCH" }),
    );

    const extra = wire();
    (extra.componentClasses as Record<string, Record<string, unknown>>).Button!.extra = true;
    expect(() => closeSessionCatalogValuesV1(extra)).toThrow(TypeError);

    const renamed = wire();
    (renamed.componentRoots as Record<string, Record<string, unknown>>).Card!.component = "Other";
    expect(() => closeSessionCatalogValuesV1(renamed)).toThrow(TypeError);

    expect(() =>
      closeSessionCatalogValuesV1({ ...wire(), componentsRenderingChildrenOnce: [1] }),
    ).toThrow(TypeError);
    expect(() => closeSessionCatalogValuesV1({ ...wire(), more: 1 })).toThrow(TypeError);
  });
});
