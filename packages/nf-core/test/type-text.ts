/**
 * Test support: build type nodes from the small TypeScript type spellings hand-built test
 * trees use (`string`, `Promise<T>`, `A.B`, `T[]`, `A | B`, `{ a: T; b?: U }`, `typeof x`, `"lit"`),
 * so a test that used to write a `TypeAnn` text atom writes the same text and gets type nodes. The
 * product lowering is `@karst/nf-transform`'s `type-lowering.ts`; this parser refuses anything else.
 */
import { TYPE_KEYWORDS, type NormKind } from "../src/index";

export type TypeNodeBuilder<N> = (kind: NormKind, atoms: string[], children: N[]) => N;

const KEYWORDS: ReadonlySet<string> = new Set(TYPE_KEYWORDS);

/** The type nodes `text` spells, built bottom-up with `build`. */
function typeNodeFrom<N>(text: string, builder: TypeNodeBuilder<N>): N {
  const build = (kind: string, atoms: readonly string[], children: readonly N[]): N =>
    builder(kind as NormKind, [...atoms], [...children]);
  const tokens = text.match(/\.\.\.|[A-Za-z_$À-￿][\w$À-￿]*|"[^"]*"|\d+|\S/gu) ?? [];
  let at = 0;
  const peek = (): string | undefined => tokens[at];
  const take = (expected?: string): string => {
    const token = tokens[at++];
    if (token === undefined || (expected !== undefined && token !== expected)) {
      throw new Error(
        `type text ${JSON.stringify(text)}: expected ${expected ?? "a token"}, got ${token}`,
      );
    }
    return token;
  };
  const union = (): N => {
    const members = [postfix()];
    while (peek() === "|") {
      take("|");
      members.push(postfix());
    }
    return members.length === 1 ? members[0]! : build("UnionType", [], members);
  };
  const postfix = (): N => {
    let type = primary();
    while (peek() === "[" && tokens[at + 1] === "]") {
      take("[");
      take("]");
      type = build("ArrayType", [], [type]);
    }
    return type;
  };
  const entity = (): string[] => {
    const segments = [take()];
    while (peek() === ".") {
      take(".");
      segments.push(take());
    }
    return segments;
  };
  const args = (): N[] => {
    if (peek() !== "<") return [];
    take("<");
    const list = [union()];
    while (peek() === ",") {
      take(",");
      list.push(union());
    }
    take(">");
    return list;
  };
  const primary = (): N => {
    const token = peek();
    if (token === undefined) throw new Error(`type text ${JSON.stringify(text)}: expected a type`);
    if (token.startsWith('"')) {
      take();
      return build("LiteralType", ["string", token.slice(1, -1)], []);
    }
    if (/^\d+$/u.test(token)) {
      take();
      return build("LiteralType", ["number", token], []);
    }
    if (token === "true" || token === "false") {
      take();
      return build("LiteralType", ["boolean", token], []);
    }
    if (token === "typeof") {
      take();
      const name = entity();
      return build("TypeQuery", name, args());
    }
    if (token === "{") return object();
    if (KEYWORDS.has(token)) {
      take();
      return build("TypeKeyword", [token], []);
    }
    const name = entity();
    return build("TypeRef", name, args());
  };
  const object = (): N => {
    take("{");
    const members: N[] = [];
    while (peek() !== "}") {
      const name = take();
      const optional = peek() === "?";
      if (optional) take("?");
      take(":");
      members.push(build("PropertySig", optional ? [name, "optional"] : [name], [union()]));
      if (peek() === ";" || peek() === ",") take();
    }
    take("}");
    return build("ObjectType", [], members);
  };
  const type = union();
  if (at !== tokens.length)
    throw new Error(`type text ${JSON.stringify(text)}: trailing ${tokens[at]}`);
  return type;
}

/** A `TypeAnn` holding the type `text` spells. */
export function typeAnnFrom<N>(text: string, build: TypeNodeBuilder<N>): N {
  return build("TypeAnn", [], [typeNodeFrom(text, build)]);
}
