/**
 * The environment names of prepared NF units are kept by unit id, the content id of the unit's
 * projection, module NF and body. A restart prepares the client and server units again with the
 * same ids and seeds the names the snapshot stored, so the first publication after it walks only
 * the units an edit changed; the seeded names equal a walk of the same unit.
 */
import type { WorkSinkV1 } from "@karst/crypto/work";
import { describe, expect, test } from "vitest";

import { normalizeProjectModules } from "../src/project";
import {
  seedUnitEnvironmentReadNamesV1,
  unitEnvironmentReadNamesRowsV1,
  unitEnvironmentReadNamesV1,
} from "../src/server-operation-admission";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

function walkedDuring<T>(run: () => T): { value: T; walked: number } {
  let walked = 0;
  const sink = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
  const prior = sink.__karstWorkSinkV1;
  sink.__karstWorkSinkV1 = {
    count: (name, amount) => {
      if (name === "nf.environment-read-names.units-walked") walked += amount;
    },
    span() {},
    mark() {},
  };
  try {
    return { value: run(), walked };
  } finally {
    if (prior === undefined) delete sink.__karstWorkSinkV1;
    else sink.__karstWorkSinkV1 = prior;
  }
}

describe("unit environment names by unit id", () => {
  test("a unit prepared again reads stored names equal to a walk", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "src/env.ts",
          source:
            "export const a = import.meta.env.PUBLIC_A;\n" +
            "export const b = process.env.SECRET_B;\n" +
            "export function c() { const { PUBLIC_C } = import.meta.env; return PUBLIC_C; }\n",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const node = project.files[0]!.nf;
    const unit = (id: string, body: readonly number[]) => ({
      id,
      node,
      unit: { projection: "client", body },
    });
    // A fresh process knows no unit.
    seedUnitEnvironmentReadNamesV1([]);
    const first = walkedDuring(() => unitEnvironmentReadNamesV1([unit("u:ac", [0, 2])]));
    expect(first.value).toEqual(["PUBLIC_A", "PUBLIC_C"]);
    expect(first.walked).toBe(1);
    const stored = unitEnvironmentReadNamesRowsV1();
    expect(stored).toEqual([["client", "u:ac", ["PUBLIC_A", "PUBLIC_C"]]]);
    // A second record of the projection keeps the unchanged unit by id: only the new one is walked.
    const kept = walkedDuring(() =>
      unitEnvironmentReadNamesV1([unit("u:ac", [0, 2]), unit("u:b", [1])]),
    );
    expect(kept).toEqual({ value: ["PUBLIC_A", "PUBLIC_C", "SECRET_B"], walked: 1 });

    // A restart: restore replaces what the process knew with the stored rows. The stored unit
    // reads its names; the unit the snapshot did not hold is walked.
    seedUnitEnvironmentReadNamesV1(stored);
    const restored = walkedDuring(() =>
      unitEnvironmentReadNamesV1([unit("u:ac", [0, 2]), unit("u:b", [1])]),
    );
    expect(restored).toEqual({ value: ["PUBLIC_A", "PUBLIC_C", "SECRET_B"], walked: 1 });
    expect(unitEnvironmentReadNamesRowsV1()).toEqual([
      ["client", "u:ac", ["PUBLIC_A", "PUBLIC_C"]],
      ["client", "u:b", ["SECRET_B"]],
    ]);
  });

  test("malformed stored rows throw", () => {
    expect(() => seedUnitEnvironmentReadNamesV1({})).toThrow(TypeError);
    expect(() => seedUnitEnvironmentReadNamesV1([["client", "u", [1]]])).toThrow(TypeError);
  });
});
