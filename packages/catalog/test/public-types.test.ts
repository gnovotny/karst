import { expect, test } from "vitest";
import { AUTHOR_IMPORTABLE_TYPE_EXPORTS } from "../../nf-transform/src/reserved-capabilities";
import { PUBLIC_TYPE_EXPORTS } from "../src/solid-roster/public-surface";

// Normalization admits a `karst/catalog` type binding from its own roster, which the barrels'
// type list must equal: a name only in the barrel is unimportable, one only in the roster unresolved.
test("the karst/catalog type roster equals the barrels' public type exports", () => {
  expect([...AUTHOR_IMPORTABLE_TYPE_EXPORTS.get("karst/catalog")!].sort()).toEqual(
    PUBLIC_TYPE_EXPORTS.map(({ exportName }) => exportName).sort(),
  );
});
