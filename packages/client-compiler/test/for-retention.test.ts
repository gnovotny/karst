import { parseSync, types as t } from "@babel/core";
import { describe, expect, it } from "vitest";
import { forRetentionDescriptor } from "../src/compile/for-retention";

function descriptor(attributes: string) {
  const ast = parseSync(`<For ${attributes} />`, {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
  });
  const statement = ast!.program.body[0];
  if (!t.isExpressionStatement(statement) || !t.isJSXElement(statement.expression))
    throw Error("fixture");
  return forRetentionDescriptor(statement.expression.openingElement);
}

describe("native-list selector evidence", () => {
  it.each([
    ["keyed={row => row}", []],
    ["keyed={(other: Item) => other.id}", ["id"]],
    ["keyed={row => row.owner.id}", ["owner", "id"]],
    ["{...props} keyed={row => row.id}", ["id"]],
  ])("certifies the literal projection %s", (attributes, path) => {
    expect(descriptor(attributes as string)).toEqual({ selectorPath: path });
  });
  it.each([
    "keyed={row => row.id} {...props}",
    "keyed={row => row.id} keyed={row => row + suffix}",
    "keyed={row => row + suffix}",
    "keyed={row => row[key]}",
    "keyed={row => row.id()}",
    "keyed={async row => row.id}",
    "keyed={(row = fallback) => row.id}",
    "keyed={row => row?.id}",
    "keyed={row => this.id}",
    "keyed={select}",
  ])("leaves %s uncertified", (attributes) => {
    expect(descriptor(attributes)).toBeUndefined();
  });
});
