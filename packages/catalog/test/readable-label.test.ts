import { describe, expect, test } from "vitest";
import { pluralLabel, singularKey } from "../src/readable-label";

describe("singularKey: a collection name's last word made singular, as ManyToMany names a link's relationship", () => {
  test("inverts pluralLabel's regular rules and its irregular and unchanged words", () => {
    expect(
      [
        "recipes",
        "ingredients",
        "categories",
        "boxes",
        "classes",
        "statuses",
        "dishes",
        "people",
        "teamPeople",
        "order_items",
        "staff",
        "series",
        "URLs",
        "status",
        "related",
      ].map(singularKey),
    ).toEqual([
      "recipe",
      "ingredient",
      "category",
      "box",
      "class",
      "status",
      "dish",
      "person",
      "teamPerson",
      "order_item",
      "staff",
      "series",
      "URL",
      "status",
      "related",
    ]);
  });

  test("a vowel before uses and kies or vies drop only the s; news stays; a lone s is kept", () => {
    expect(
      ["houses", "warehouses", "causes", "movies", "cookies", "news", "s"].map(singularKey),
    ).toEqual(["house", "warehouse", "cause", "movie", "cookie", "news", "s"]);
  });

  test("a singular word's plural label comes back to it", () => {
    for (const word of ["recipe", "category", "box", "person", "child", "course", "student"])
      expect(singularKey(pluralLabel(word).toLowerCase()), word).toBe(word);
  });
});
