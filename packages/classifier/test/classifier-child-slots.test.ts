// Child slots in the construction pool: which child templates a slot offers.
import { describe, expect, it } from "vitest";

import {
  buildClassifierConstructionPool,
  type ClassifierCatalogPort,
  type ClassifierCatalogSlot,
} from "../src/construction-pool.js";

/**
 * A catalog of `Page`, whose optional `content` slot names `named` (or is open to every template
 * when `named` is undefined), and the children `Fits` and `Misfit`. Read under a parent, `Misfit`
 * needs a binding nothing provides; `Fits` needs nothing. Both need a binding of their own, so
 * neither is a construction.
 */
function catalog(named: readonly string[] | undefined): ClassifierCatalogPort {
  const child = (library: string) => ({
    template: { library },
    description: `${library} child`,
    slots: [{ id: "row", kind: "scope-binding", required: true }],
  });
  return {
    list: async () => [
      {
        template: { library: "Page" },
        description: "A page",
        slots: [{ id: "content", kind: "child-template", required: false }],
      },
      child("Fits"),
      child("Misfit"),
    ],
    read: async (template, fills): Promise<readonly ClassifierCatalogSlot[]> => {
      if (!("library" in template) || template.library !== "Page") return [];
      const content = fills.content;
      return [
        {
          id: "content",
          kind: "child-template",
          required: false,
          type: "JSX.Element",
          dependsOn: [],
          ...(named === undefined ? {} : { templates: named }),
          candidates: (named ?? ["Fits", "Misfit"]).map((library) => ({ value: { library } })),
        },
        ...(content?.kind === "child-template" &&
        "library" in content.template &&
        content.template.library === "Misfit"
          ? [
              {
                id: "content/row",
                kind: "scope-binding",
                required: true,
                type: "() => unknown",
                dependsOn: [],
                candidates: [],
              },
            ]
          : []),
      ];
    },
    expressionSlot: async () => undefined,
  };
}

const offered = async (named: readonly string[] | undefined) => {
  const pool = await buildClassifierConstructionPool(catalog(named));
  if ("refused" in pool) throw new Error(JSON.stringify(pool));
  const page = pool.constructions.find((row) => row.name === "Page")!;
  const slot = page.slots.find((row) => row.slot === "content");
  return slot?.kind === "child"
    ? slot.children.map((row) => ({ name: row.name, deferred: row.deferred === true }))
    : slot?.kind;
};

describe("child slot options", () => {
  it("a slot naming its templates offers only those that fit, each still read again once chosen", async () => {
    expect(await offered(["Fits", "Misfit"])).toEqual([{ name: "Fits", deferred: true }]);
  });

  it("a slot naming one template that does not fit offers nothing, so an optional one is not asked", async () => {
    expect(await offered(["Misfit"])).toBeUndefined();
  });

  it("a slot open to every template offers each unread, a misfit too", async () => {
    expect(await offered(undefined)).toEqual([
      { name: "Fits", deferred: true },
      { name: "Misfit", deferred: true },
    ]);
  });
});
