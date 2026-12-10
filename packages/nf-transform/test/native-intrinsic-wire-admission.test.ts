import type { NormNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { assignIds } from "../src/hash";
import { proto, NormalizeError, type ProtoNode } from "../src/proto";
import { admitWireProject } from "../src/wire-admission";
import { normalizeSource } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

function replaceFirstElementTag(root: NormNode, tag: string): ProtoNode {
  let replaced = false;
  const visit = (node: NormNode): ProtoNode => {
    const replace = !replaced && node.kind === "Element";
    if (replace) replaced = true;
    return proto(
      node.kind,
      replace ? [tag] : node.atoms,
      node.children.map(visit),
      (node as { readonly exported?: true }).exported === true ? { exported: true } : undefined,
    );
  };
  const rewritten = visit(root);
  expect(replaced).toBe(true);
  return rewritten;
}

describe("native intrinsic wire admission", () => {
  test("refuses a reidentified legacy html: tag alias through the coded wire envelope", async () => {
    const honest = await normalizeSource("export const root = <div />;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const forged = await assignIds(replaceFirstElementTag(honest, "html:div"));

    const error = await admitWireProject([{ path: "app/main.tsx", nf: forged }], "wire").then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(NormalizeError);
    expect(error).toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      repair: { id: "refuse-wire" },
      detail: expect.stringContaining(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: cannot print element key html:div",
      ),
    });
  });
});
